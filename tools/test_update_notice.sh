#!/bin/bash
# Tests the update notification's scheduling and decision rules (android/.../UpdateNoticePlan.java) on a plain JDK,
# plus source invariants in UpdateNotice, HermesService and MainActivity (real-time non-waking alarm instead of a
# deep-sleep-paused Handler delay, onResume catch-up, notification-permission gate, User-Agent header).
# Needs javac 11+. Also run by tools/java-check.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/src/com/omarqaterge/hermesmobile"
cp android/src/com/omarqaterge/hermesmobile/UpdateVersion.java \
   android/src/com/omarqaterge/hermesmobile/UpdateNoticePlan.java \
   "$T/src/com/omarqaterge/hermesmobile/"
cat > "$T/src/com/omarqaterge/hermesmobile/UpdateNoticePlanTest.java" <<'JAVA'
package com.omarqaterge.hermesmobile;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

public class UpdateNoticePlanTest {
    static int fails = 0;

    static void check(String what, boolean ok) {
        System.out.println((ok ? "PASS  " : "FAIL  ") + what);
        if (!ok) fails++;
    }

    public static void main(String[] args) throws Exception {
        long H = 3600_000L;
        long M = 60_000L;
        long now = 1_700_000_000_000L;

        // constants are bounded and sane
        check("CHECK_MS is 6 h", UpdateNoticePlan.CHECK_MS == 6 * H);
        check("INITIAL_DELAY_MS is 2 min", UpdateNoticePlan.INITIAL_DELAY_MS == 2 * M);
        check("RETRY_MS is 15 min", UpdateNoticePlan.RETRY_MS == 15 * M);

        // shouldCheck: throttle successful checks by CHECK_MS, failed attempts by RETRY_MS, handle clock rewind
        check("first check (never checked) runs", UpdateNoticePlan.shouldCheck(now, 0, 0, false));
        check("within CHECK_MS is throttled", !UpdateNoticePlan.shouldCheck(now, now - 5 * H, 0, false));
        check("at CHECK_MS runs again", UpdateNoticePlan.shouldCheck(now, now - 6 * H, 0, false));
        check("within RETRY_MS after failed attempt is throttled", !UpdateNoticePlan.shouldCheck(now, 0, now - 5 * M, false));
        check("at RETRY_MS after failed attempt retries", UpdateNoticePlan.shouldCheck(now, 0, now - 15 * M, false));
        check("force bypasses both throttles", UpdateNoticePlan.shouldCheck(now, now - 1000, now - 1000, true));
        check("clock jumped backwards does not freeze checks forever", UpdateNoticePlan.shouldCheck(now, now + H, now + M, false));

        // nextDelayMs: exact remaining real-time window, never pushing a restart out by a full CHECK_MS
        check("initial start when never checked waits INITIAL_DELAY_MS",
            UpdateNoticePlan.nextDelayMs(now, 0, 0, true) == UpdateNoticePlan.INITIAL_DELAY_MS);
        check("initial start 5 h after last check waits remaining 1 h (not full 6 h)",
            UpdateNoticePlan.nextDelayMs(now, now - 5 * H, 0, true) == 1 * H);
        check("initial start 5h59m after last check waits at least INITIAL_DELAY_MS",
            UpdateNoticePlan.nextDelayMs(now, now - 6 * H + M, 0, true) == UpdateNoticePlan.INITIAL_DELAY_MS);
        check("initial start when overdue waits INITIAL_DELAY_MS",
            UpdateNoticePlan.nextDelayMs(now, now - 10 * H, 0, true) == UpdateNoticePlan.INITIAL_DELAY_MS);
        check("after successful check waits CHECK_MS",
            UpdateNoticePlan.nextDelayMs(now, now, now, false) == UpdateNoticePlan.CHECK_MS);
        check("after failed check (checked not updated) waits RETRY_MS",
            UpdateNoticePlan.nextDelayMs(now, 0, now, false) == UpdateNoticePlan.RETRY_MS);
        check("after skipped check (notifications off, neither timestamp set) waits CHECK_MS without spinning",
            UpdateNoticePlan.nextDelayMs(now, 0, 0, false) == UpdateNoticePlan.CHECK_MS);
        check("after onResume check 2 h ago, rearm waits remaining 4 h",
            UpdateNoticePlan.nextDelayMs(now, now - 2 * H, now - 2 * H, false) == 4 * H);

        // decide: version compare, APK presence, deduplication
        check("same version -> CANCEL",
            UpdateNoticePlan.decide("0.9.11", "v0.9.11", true, "") == UpdateNoticePlan.Outcome.CANCEL);
        check("installed newer than release -> CANCEL",
            UpdateNoticePlan.decide("0.9.12", "v0.9.11", true, "") == UpdateNoticePlan.Outcome.CANCEL);
        check("empty tag -> CANCEL",
            UpdateNoticePlan.decide("0.9.10", "", true, "") == UpdateNoticePlan.Outcome.CANCEL);
        check("newer release with devtools suffix installed -> NOTIFY",
            UpdateNoticePlan.decide("0.9.10+devtools", "v0.9.11", true, "") == UpdateNoticePlan.Outcome.NOTIFY);
        check("same release with devtools suffix installed -> CANCEL (not treated as 0.9.0)",
            UpdateNoticePlan.decide("0.9.11+devtools", "v0.9.11", true, "") == UpdateNoticePlan.Outcome.CANCEL);
        check("newer release without APK yet -> WAIT_APK",
            UpdateNoticePlan.decide("0.9.10", "v0.9.11", false, "") == UpdateNoticePlan.Outcome.WAIT_APK);
        check("newer release already notified -> SKIP_NOTIFIED",
            UpdateNoticePlan.decide("0.9.10", "v0.9.11", true, "0.9.11") == UpdateNoticePlan.Outcome.SKIP_NOTIFIED);
        check("newer release already notified with leading v -> SKIP_NOTIFIED",
            UpdateNoticePlan.decide("0.9.10", "v0.9.11", true, "v0.9.11") == UpdateNoticePlan.Outcome.SKIP_NOTIFIED);
        check("newer release not yet notified -> NOTIFY",
            UpdateNoticePlan.decide("0.9.10", "v0.9.11", true, "0.9.10") == UpdateNoticePlan.Outcome.NOTIFY);

        // saveChecked: only persist CHECK_MS window when the result is settled
        check("CANCEL saves checked", UpdateNoticePlan.saveChecked(UpdateNoticePlan.Outcome.CANCEL, false));
        check("SKIP_NOTIFIED saves checked", UpdateNoticePlan.saveChecked(UpdateNoticePlan.Outcome.SKIP_NOTIFIED, false));
        check("WAIT_APK does not save checked", !UpdateNoticePlan.saveChecked(UpdateNoticePlan.Outcome.WAIT_APK, false));
        check("NOTIFY saves checked when posted", UpdateNoticePlan.saveChecked(UpdateNoticePlan.Outcome.NOTIFY, true));
        check("NOTIFY does not save checked when notification blocked", !UpdateNoticePlan.saveChecked(UpdateNoticePlan.Outcome.NOTIFY, false));

        // source invariants across Android classes
        String un = new String(Files.readAllBytes(Paths.get("android/src/com/omarqaterge/hermesmobile/UpdateNotice.java")), StandardCharsets.UTF_8);
        String svc = new String(Files.readAllBytes(Paths.get("android/src/com/omarqaterge/hermesmobile/HermesService.java")), StandardCharsets.UTF_8);
        String act = new String(Files.readAllBytes(Paths.get("android/src/com/omarqaterge/hermesmobile/MainActivity.java")), StandardCharsets.UTF_8);
        check("UpdateNotice checks areNotificationsEnabled", un.contains("areNotificationsEnabled()"));
        check("UpdateNotice checks channel IMPORTANCE_NONE", un.contains("IMPORTANCE_NONE"));
        check("UpdateNotice sets User-Agent header", un.contains("\"User-Agent\""));
        check("UpdateNotice re-arms service alarm after check", un.contains("HermesService.rearmUpdateCheck()"));
        check("HermesService arms non-waking ELAPSED_REALTIME alarm for update check",
            svc.contains("AlarmManager.ELAPSED_REALTIME") && svc.contains("\"hermux:update-check\""));
        check("HermesService cancels updateAlarm in onDestroy", svc.contains("am.cancel(updateAlarm)"));
        check("MainActivity.onResume triggers UpdateNotice.check", act.contains("UpdateNotice.check(this, false)"));

        System.out.println(fails == 0 ? "\nALL PASSED" : "\n" + fails + " FAILED");
        System.exit(fails == 0 ? 0 : 1);
    }
}
JAVA
javac -encoding UTF-8 -d "$T/out" "$T"/src/com/omarqaterge/hermesmobile/*.java
java -cp "$T/out" com.omarqaterge.hermesmobile.UpdateNoticePlanTest
