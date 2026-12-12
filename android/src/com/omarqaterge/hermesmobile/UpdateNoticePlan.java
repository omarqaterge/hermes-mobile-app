package com.omarqaterge.hermesmobile;

/**
 * Pure scheduling and decision rules for {@link UpdateNotice}: when to hit GitHub, how long to wait for the next
 * non-waking {@code ELAPSED_REALTIME} alarm, and what to do with the release returned. Plain Java (no Android imports),
 * tested on a JDK by {@code tools/test_update_notice.sh}.
 */
final class UpdateNoticePlan {
    /** Minimum real time between successful GitHub release checks (6 h; never wakes the CPU). */
    static final long CHECK_MS = 6L * 3600_000;
    /** Delay after HermesService starts when a check is already due (2 min). */
    static final long INITIAL_DELAY_MS = 120_000;
    /** Cooldown after a failed check or a release whose APK has not been uploaded yet (15 min). */
    static final long RETRY_MS = 15L * 60_000;

    enum Outcome {
        /** Installed version is current or newer (or release had no tag): cancel any old notice and record checked. */
        CANCEL,
        /** Newer release exists, but its .apk asset is not uploaded yet: do not record checked, retry later. */
        WAIT_APK,
        /** Newer release with APK, already announced once: record checked and stay quiet. */
        SKIP_NOTIFIED,
        /** Newer release with APK, not yet announced: post the notice and record both notified and checked if posted. */
        NOTIFY
    }

    private UpdateNoticePlan() {}

    /** Whether a check should run now given the last successful check and last attempt timestamps (wall-clock ms). */
    static boolean shouldCheck(long nowMs, long lastCheckedMs, long lastAttemptMs, boolean force) {
        if (force) return true;
        if (lastCheckedMs > 0 && nowMs >= lastCheckedMs && nowMs - lastCheckedMs < CHECK_MS) return false;
        if (lastAttemptMs > 0 && nowMs >= lastAttemptMs && nowMs - lastAttemptMs < RETRY_MS) return false;
        return true;
    }

    /**
     * Real-time delay (ms) until the next non-waking {@code ELAPSED_REALTIME} check.
     * On service start ({@code initial}), waits at least {@link #INITIAL_DELAY_MS}; if the last check is still fresh,
     * waits only the remaining time instead of pushing the next check out by a full {@link #CHECK_MS}.
     * After a check or skip ({@code !initial}), waits the exact remaining window (or {@link #CHECK_MS} if none).
     */
    static long nextDelayMs(long nowMs, long lastCheckedMs, long lastAttemptMs, boolean initial) {
        long remChecked = (lastCheckedMs > 0 && nowMs >= lastCheckedMs) ? CHECK_MS - (nowMs - lastCheckedMs) : 0;
        long remAttempt = (lastAttemptMs > 0 && nowMs >= lastAttemptMs) ? RETRY_MS - (nowMs - lastAttemptMs) : 0;
        long rem = Math.max(remChecked, remAttempt);
        if (initial) return rem > INITIAL_DELAY_MS ? rem : INITIAL_DELAY_MS;
        return rem > 0 ? rem : CHECK_MS;
    }

    /** Strips a leading v/V and whitespace from a release tag. */
    static String normalizeTag(String tag) {
        if (tag == null) return "";
        return tag.trim().replaceFirst("^[vV]", "");
    }

    /** What to do with a release response from GitHub. */
    static Outcome decide(String currentVersion, String latestTag, boolean hasApk, String lastNotifiedVersion) {
        String latest = normalizeTag(latestTag);
        if (latest.isEmpty() || !UpdateVersion.newer(latest, currentVersion)) return Outcome.CANCEL;
        if (!hasApk) return Outcome.WAIT_APK;
        if (latest.equals(normalizeTag(lastNotifiedVersion))) return Outcome.SKIP_NOTIFIED;
        return Outcome.NOTIFY;
    }

    /** Whether to persist the {@code checked} timestamp (suppressing further checks for {@link #CHECK_MS}). */
    static boolean saveChecked(Outcome outcome, boolean notifiedOk) {
        if (outcome == Outcome.CANCEL || outcome == Outcome.SKIP_NOTIFIED) return true;
        return outcome == Outcome.NOTIFY && notifiedOk;
    }
}
