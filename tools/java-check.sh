#!/bin/bash
# Compile-check the Android Java without the Android SDK (cloud sessions): javac against Robolectric's
# android-all jar from Maven Central (framework classes of Android 16) and a stub R generated from res/.
# It only proves the code compiles; it builds no APK. Needs JDK 21+ (the jar's class files). Usage: tools/java-check.sh
set -euo pipefail
cd "$(dirname "$0")/../android"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/hermes-mobile"
JAR="$CACHE/android-all-16.jar"
mkdir -p "$CACHE"
# The jar is code javac loads, so it must be exactly the one checked in here: a download (or a cached copy) with any
# other SHA-256 is refused and not kept.
JAR_SHA256=8b74a0a137330658d2f33f0dc715d42734f74ba8b2d7014fc2e95aa40d3f682d
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
if [ ! -s "$JAR" ]; then
  curl -sSfL -o "$JAR.part" \
    https://repo1.maven.org/maven2/org/robolectric/android-all/16-robolectric-13921718/android-all-16-robolectric-13921718.jar
  mv "$JAR.part" "$JAR"
fi
[ "$(sha256 "$JAR")" = "$JAR_SHA256" ] || { rm -f "$JAR"; echo "java-check: $JAR is not the expected android-all jar (SHA-256); removed, run again" >&2; exit 1; }
SHERPA_JAR=$(../tools/sherpa-onnx.sh --jar-only | sed -n 1p) # LocalStt's speech engine (Java API only)
OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/gen/com/omarqaterge/hermesmobile" "$OUT/classes"
{
  echo "package com.omarqaterge.hermesmobile; public final class R {"
  for kind in drawable mipmap xml layout; do
    names=$(find res -path "res/$kind*" -type f 2>/dev/null | sed 's#.*/##; s#\..*##' | sort -u)
    echo "  public static final class $kind {"
    i=0; for n in $names; do i=$((i+1)); echo "    public static final int $n = 0x7f0$i;"; done
    echo "  }"
  done
  echo "  public static final class string {"
  i=0; for n in $(grep -o 'name="[^"]*"' res/values/strings.xml | sed 's/name="//; s/"//'); do i=$((i+1)); echo "    public static final int $n = 0x7f1$i;"; done
  echo "  }"
  echo "}"
} > "$OUT/gen/com/omarqaterge/hermesmobile/R.java"
set +e
javac -encoding UTF-8 -source 11 -target 11 -Xlint:-options -nowarn -proc:none -classpath "$JAR:$SHERPA_JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java') 2>&1 | grep -v '^Picked up JAVA_TOOL_OPTIONS'
rc=${PIPESTATUS[0]}
[ "$rc" = 0 ] && echo "java-check: OK" || { echo "java-check: FAILED"; exit 1; }
# The Shizuku keeper's decision logic (plain JVM, no Android classes); the cwd is android/ here.
../tools/test_shizuku_keeper.sh > "$OUT/keeper.txt" 2>&1 || { grep -v '^PASS' "$OUT/keeper.txt"; echo "java-check: keeper test FAILED"; exit 1; }
echo "java-check: keeper test $(tail -1 "$OUT/keeper.txt")"
# On-device dictation's model helper (plain JVM): catalogue, model detection, text tidying.
../tools/test_stt_models.sh > "$OUT/stt.txt" 2>&1 || { grep -v '^PASS' "$OUT/stt.txt"; echo "java-check: STT models test FAILED"; exit 1; }
echo "java-check: STT models test $(tail -1 "$OUT/stt.txt")"
# The phone-data gate (grants, the Full access pass, the wording of a request) on a plain JDK; the wording uses the jar above.
../tools/test_phone_data_grants.sh > "$OUT/pdgrants.txt" 2>&1 || { grep -v '^PASS' "$OUT/pdgrants.txt"; echo "java-check: phone data grants test FAILED"; exit 1; }
echo "java-check: phone data grants test $(tail -1 "$OUT/pdgrants.txt")"
# The remote-request filter for chats that have read phone data (RemoteGuard.java) on a plain JDK.
../tools/test_remote_guard.sh > "$OUT/remoteguard.txt" 2>&1 || { grep -v '^PASS' "$OUT/remoteguard.txt"; echo "java-check: remote guard test FAILED"; exit 1; }
echo "java-check: remote guard test $(tail -1 "$OUT/remoteguard.txt")"
# Local authentication (LocalAuth.java, LocalClient.java) on a plain JDK: the shared vectors and fake local servers.
../tools/test_local_auth.sh > "$OUT/localauth.txt" 2>&1 || { grep -v '^PASS' "$OUT/localauth.txt"; echo "java-check: local auth test FAILED"; exit 1; }
echo "java-check: local auth test $(tail -1 "$OUT/localauth.txt")"
# The server half of local authentication (LocalServer.java, used by BgHost) on a plain JDK with loopback sockets.
../tools/test_local_server.sh > "$OUT/localserver.txt" 2>&1 || { grep -v '^PASS' "$OUT/localserver.txt"; echo "java-check: local server test FAILED"; exit 1; }
echo "java-check: local server test $(tail -1 "$OUT/localserver.txt")"
# The owner of the shared key (LocalKey.java): grace, rotation, confirm, the key file command run by sh.
../tools/test_local_key.sh > "$OUT/localkey.txt" 2>&1 || { grep -v '^PASS' "$OUT/localkey.txt"; echo "java-check: local key test FAILED"; exit 1; }
echo "java-check: local key test $(tail -1 "$OUT/localkey.txt")"
# The app's own listener on 9121 (EventsListener.java): the hello and signed requests, the raw key, bounds, the bind retry plan.
../tools/test_events_listener.sh > "$OUT/eventslistener.txt" 2>&1 || { grep -v '^PASS' "$OUT/eventslistener.txt"; echo "java-check: events listener test FAILED"; exit 1; }
echo "java-check: events listener test $(tail -1 "$OUT/eventslistener.txt")"
# The app as a client of local servers (LocalDashboard.java, LocalClient's token step and ticker poke): fake servers,
# the plugin's own server halves when python3 is there, the alert decision table, the result receiver's nonce check.
../tools/test_local_dashboard.sh > "$OUT/localdash.txt" 2>&1 || { grep -v '^PASS' "$OUT/localdash.txt"; echo "java-check: local dashboard test FAILED"; exit 1; }
echo "java-check: local dashboard test $(tail -1 "$OUT/localdash.txt")"
# The app's record of chats that asked to read phone data (PhoneDataChats.java) on a plain JDK.
../tools/test_phone_data_chats.sh > "$OUT/pdchats.txt" 2>&1 || { grep -v '^PASS' "$OUT/pdchats.txt"; echo "java-check: phone data chats test FAILED"; exit 1; }
echo "java-check: phone data chats test $(tail -1 "$OUT/pdchats.txt")"
# The confirmed live sessions of "Confirm approvals with fingerprint" (ApprovalLock.java), with the jar checked above.
ANDROID_ALL_JAR="$JAR" ../tools/test_approval_lock.sh > "$OUT/approvallock.txt" 2>&1 || { grep -v '^PASS' "$OUT/approvallock.txt"; echo "java-check: approval lock test FAILED"; exit 1; }
echo "java-check: approval lock test $(tail -1 "$OUT/approvallock.txt")"
# Settings → Notifications (NotifyChoice.java, the keyed bridge methods, what each switch gates in HermesService).
ANDROID_ALL_JAR="$JAR" ../tools/test_notify_choice.sh > "$OUT/notifychoice.txt" 2>&1 || { grep -v '^PASS' "$OUT/notifychoice.txt"; echo "java-check: notify choice test FAILED"; exit 1; }
echo "java-check: notify choice test $(tail -1 "$OUT/notifychoice.txt")"
# App-icon badge count plan (BadgePlan.java) and RemoteInput card dismissal in HermesService.
../tools/test_badge_and_reply.sh > "$OUT/badge.txt" 2>&1 || { grep -v '^PASS' "$OUT/badge.txt"; echo "java-check: badge and reply test FAILED"; exit 1; }
echo "java-check: badge and reply test $(tail -1 "$OUT/badge.txt")"
# MainActivity configChanges and live fontScale / uiMode updates.
../tools/test_config_changes.sh > "$OUT/cfgchanges.txt" 2>&1 || { grep -v '^PASS' "$OUT/cfgchanges.txt"; echo "java-check: config changes test FAILED"; exit 1; }
echo "java-check: config changes test $(tail -1 "$OUT/cfgchanges.txt")"
# Native microphone release on pause, Live mode end, and leaving the chat screen.
../tools/test_voice_mic.sh > "$OUT/voicemic.txt" 2>&1 || { grep -v '^PASS' "$OUT/voicemic.txt"; echo "java-check: voice mic test FAILED"; exit 1; }
echo "java-check: voice mic test $(tail -1 "$OUT/voicemic.txt")"
# Markdown parsing/formatting for the island panel's Done state and the Done notification card.
../tools/test_island_markdown.sh > "$OUT/islandmd.txt" 2>&1 || { grep -v '^PASS' "$OUT/islandmd.txt"; echo "java-check: island markdown test FAILED"; exit 1; }
echo "java-check: island markdown test $(tail -1 "$OUT/islandmd.txt")"
