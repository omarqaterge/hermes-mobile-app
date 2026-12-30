#!/bin/bash
# Build the Hermes phone app without Gradle: aapt2 + javac + d8 + zipalign + apksigner.
# Output: build/hermes-mobile.apk (signed with a local key in ~/.android/hermes-mobile.keystore, or $KEYSTORE).
set -euo pipefail
# A release build (KEYSTORE is the release key CI passes) must never carry WebView remote debugging. This check is
# first, before any SDK check, so tools/test_devtools_guard.sh needs no Android SDK.
if [ -n "${HM_DEVTOOLS:-}" ] && [ -n "${KEYSTORE:-}" ]; then
  echo "refusing to build: HM_DEVTOOLS (WebView remote debugging) can't be combined with KEYSTORE (a release build)" >&2
  exit 1
fi
cd "$(dirname "$0")"

SDK="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
JAVA_HOME="${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}"
export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"
PLATFORM=35          # targetSdk
COMPILE_PLATFORM=36  # compile against Android 16 APIs (Live Updates)
BT="$SDK/build-tools/35.0.0"
ANDROID_JAR="$SDK/platforms/android-$COMPILE_PLATFORM/android.jar"
VERSION_NAME="${VERSION_NAME:-0.1.0}"
VERSION_CODE="${VERSION_CODE:-1}"
DEVTOOLS=0
if [ "${HM_DEVTOOLS:-}" = "1" ]; then DEVTOOLS=1; VERSION_NAME="$VERSION_NAME+devtools"; fi
KS="${KEYSTORE:-$HOME/.android/hermes-mobile.keystore}"  # CI passes the release key here
# The keystore's password comes from KEYSTORE_PASS (CI: the repository secret of the same name), the key's from
# KEYSTORE_KEY_PASS (default: the same). A local build with neither keeps the old default, which is public, so it only
# suits the local test key. Both reach keytool and apksigner through the environment, never the command line.
if [ -z "${KEYSTORE_PASS:-}" ]; then
  if [ -n "${KEYSTORE:-}" ]; then
    echo "::warning::KEYSTORE_PASS is not set: signing the release with the public default password. Re-protect the release keystore (docs/spec/07-05-versioning-and-releases.md) and set the KEYSTORE_PASS secret." >&2
  fi
  KEYSTORE_PASS=hermesmobile
fi
KEYSTORE_KEY_PASS="${KEYSTORE_KEY_PASS:-$KEYSTORE_PASS}"
export KEYSTORE_PASS KEYSTORE_KEY_PASS

[ -f "$ANDROID_JAR" ] || { echo "missing $ANDROID_JAR (sdkmanager \"platforms;android-$COMPILE_PLATFORM\")"; exit 1; }
[ -x "$BT/aapt2" ] || { echo "missing build-tools 35.0.0"; exit 1; }

# 1. web UI → assets. HM_SKIP_WEB_BUILD=1 uses the web/dist/index.html already there: the release workflow builds it in
# a job of its own, so no npm package's code runs where the signing key is. The web build reads HERMES_STATS_KEY and
# HERMES_REPORT_URL from the environment (both optional, empty by default).
if [ "${HM_SKIP_WEB_BUILD:-}" = 1 ]; then
  [ -s ../web/dist/index.html ] || { echo "HM_SKIP_WEB_BUILD=1 but there is no web/dist/index.html" >&2; exit 1; }
else
  ( cd ../web && npx vite build >/dev/null )
fi
mkdir -p assets/www
rm -rf assets/www/lazy
cp ../web/dist/index.html assets/www/index.html
if [ -d ../web/dist/lazy ]; then
  mkdir -p assets/www/lazy
  cp -R ../web/dist/lazy/. assets/www/lazy/
fi
# Settings → Uninstall Hermux runs this in Termux (Uninstall.java); shipped in the APK so it matches the app.
mkdir -p assets/phone
cp ../phone/uninstall.sh assets/phone/uninstall.sh
# The Hermux plugin, so an app update brings the phone's plugin along (PluginSync.java runs plugin-update.sh in Termux).
# plugin.txt = "STAMP HASH SHA256": the version (the last commit's time; now when the plugin folder or one of the Termux
# scripts has uncommitted changes), the files' hash and the bundle's checksum. ../phone: the Termux scripts (hm-local,
# hm-shizuku) go into the bundle's phone-scripts/, and the update copies them to ~/bin.
bash ../phone/plugin-update.sh embed ../phone/hermes-services assets/phone/plugin-update.sh  # with the supervisor script inside
bash ../phone/plugin-update.sh pack ../hermes-plugin/hermes-mobile assets/phone/plugin.tgz \
  "$(bash ../phone/plugin-update.sh source-stamp ..)" ../phone > assets/phone/plugin.txt
# "Test model" in Settings → Voice → Speech recognition transcribes this clip (LibriSpeech, CC BY 4.0; see THIRD_PARTY.md).
mkdir -p assets/stt
cp stt/sample.wav assets/stt/sample.wav

rm -rf build && mkdir -p build/gen build/classes build/dex

# 2. resources + manifest
"$BT/aapt2" compile --dir res -o build/res.zip
RES_ZIPS=(build/res.zip)
# Emulator tests only: the setup flow's installer command fetches this URL instead of main's bootstrap.sh (a working tree
# served from the Mac). MainActivity accepts only http://10.0.2.2:<port>/… (the emulator's host). Never set for a release.
if [ -n "${HM_TEST_BOOTSTRAP_URL:-}" ]; then
  echo "TEST BUILD: installer command uses $HM_TEST_BOOTSTRAP_URL" >&2
  mkdir -p build/res-test/values
  printf '<resources><string name="hm_test_bootstrap" translatable="false">%s</string></resources>\n' "$HM_TEST_BOOTSTRAP_URL" > build/res-test/values/test.xml
  "$BT/aapt2" compile --dir build/res-test -o build/res-test.zip
  RES_ZIPS+=(build/res-test.zip)
fi
# Test builds only: HM_DEVTOOLS=1 adds the string resource hm_devtools, which MainActivity.devtoolsBuild reads to turn on
# WebView remote debugging, and "+devtools" on the version name, which makes the page show its warning strip.
if [ "$DEVTOOLS" = 1 ]; then
  echo "TEST BUILD: WebView remote debugging is on" >&2
  mkdir -p build/res-devtools/values
  printf '<resources><string name="hm_devtools" translatable="false">1</string></resources>\n' > build/res-devtools/values/devtools.xml
  "$BT/aapt2" compile --dir build/res-devtools -o build/res-devtools.zip
  RES_ZIPS+=(build/res-devtools.zip)
fi
# Uncompressed 16 KB page-aligned native libs + extractNativeLibs="false" for per-ABI builds (or explicit HM_UNCOMPRESSED_SO=1);
# default universal builds keep .so compressed so the combined APK stays compact. assets/www/lazy/*.js stays compressed.
UNCOMPRESSED_SO="${HM_UNCOMPRESSED_SO:-}"
if [ -z "$UNCOMPRESSED_SO" ]; then
  if [ -n "${HM_ABI:-}" ]; then UNCOMPRESSED_SO=1; else UNCOMPRESSED_SO=0; fi
fi
MANIFEST="AndroidManifest.xml"
if [ "$UNCOMPRESSED_SO" = 1 ]; then
  MANIFEST="build/AndroidManifest.xml"
  sed 's/android:allowBackup="false">/android:allowBackup="false" android:extractNativeLibs="false">/' AndroidManifest.xml > "$MANIFEST"
  grep -q 'extractNativeLibs="false"' "$MANIFEST" || { echo "failed to set extractNativeLibs=false in $MANIFEST" >&2; exit 1; }
fi
"$BT/aapt2" link -I "$ANDROID_JAR" --manifest "$MANIFEST" -A assets \
  --min-sdk-version 26 --target-sdk-version "$PLATFORM" \
  --version-code "$VERSION_CODE" --version-name "$VERSION_NAME" \
  --java build/gen -o build/unsigned.apk "${RES_ZIPS[@]}"

# 3. Java → classes → dex. On-device dictation (LocalStt) runs on sherpa-onnx: its pure-Java API jar is compiled in and
# its native library (lib/<abi>/libsherpa-onnx-jni.so, onnxruntime linked in) goes into the APK.
SHERPA=$(../tools/sherpa-onnx.sh)
SHERPA_JAR=$(sed -n 1p <<< "$SHERPA")
SHERPA_LIBS=$(sed -n 2p <<< "$SHERPA")
find src build/gen -name '*.java' > build/sources.txt
javac -encoding UTF-8 -source 11 -target 11 -Xlint:-options -classpath "$ANDROID_JAR:$SHERPA_JAR" -d build/classes @build/sources.txt
# Prune unused sherpa-onnx classes (TTS, Speaker ID, Denoiser, KWS, etc.) by walking bytecode constant-pool refs
# from our compiled classes to compute the exact transitive closure (plus all nested $ classes).
SHERPA_DEX_JAR="$SHERPA_JAR"
if command -v python3 >/dev/null 2>&1; then
  python3 - "$SHERPA_JAR" build/classes build/sherpa-slim.jar <<'PY'
import os, struct, sys, zipfile

jar_in, classes_dir, jar_out = sys.argv[1], sys.argv[2], sys.argv[3]

def parse_k2fsa_refs(data):
    cp_count = struct.unpack(">H", data[8:10])[0]
    pos = 10
    cp = [None] * cp_count
    i = 1
    while i < cp_count:
        tag = data[pos]; pos += 1
        if tag == 1:
            ln = struct.unpack(">H", data[pos:pos+2])[0]; pos += 2
            cp[i] = ("utf8", data[pos:pos+ln].decode("utf-8", "replace")); pos += ln
        elif tag in (3, 4): pos += 4
        elif tag in (5, 6): pos += 8; i += 1
        elif tag in (7, 8, 16, 19, 20):
            idx = struct.unpack(">H", data[pos:pos+2])[0]; pos += 2
            cp[i] = (tag, idx)
        elif tag in (9, 10, 11, 12, 17, 18): pos += 4
        elif tag == 15: pos += 3
        else: raise ValueError(f"unknown constant-pool tag {tag}")
        i += 1
    refs = set()
    for e in cp:
        if e and e[0] == 7:
            u = cp[e[1]]
            if u and u[0] == "utf8":
                s = u[1]
                if s.startswith("[") and "L" in s:
                    s = s[s.index("L")+1:].rstrip(";")
                if s.startswith("com/k2fsa/"):
                    refs.add(s)
        elif e and e[0] == "utf8":
            s = e[1]
            idx = 0
            while True:
                p = s.find("Lcom/k2fsa/", idx)
                if p < 0: break
                q = s.find(";", p)
                if q < 0: break
                refs.add(s[p+1:q])
                idx = q + 1
    return refs

seeds = set()
for root, _, files in os.walk(classes_dir):
    for f in files:
        if f.endswith(".class"):
            with open(os.path.join(root, f), "rb") as fp:
                seeds |= parse_k2fsa_refs(fp.read())

with zipfile.ZipFile(jar_in, "r") as zin:
    class_names = [n for n in zin.namelist() if n.endswith(".class")]
    all_cls = {n[:-6] for n in class_names}
    graph = {n[:-6]: parse_k2fsa_refs(zin.read(n)) & all_cls for n in class_names}
    seen = set()
    stack = list(seeds & all_cls)
    while stack:
        c = stack.pop()
        if c in seen: continue
        seen.add(c)
        for r in graph[c]:
            if r not in seen: stack.append(r)
        prefix = c + "$"
        for other in all_cls:
            if other.startswith(prefix) and other not in seen:
                stack.append(other)
    if not seen:
        raise SystemExit("sherpa-onnx prune found 0 reachable classes")
    with zipfile.ZipFile(jar_out, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for c in sorted(seen):
            zout.writestr(c + ".class", zin.read(c + ".class"))
PY
  SHERPA_DEX_JAR="build/sherpa-slim.jar"
fi
D8_MODE="--release"
[ "$DEVTOOLS" = 1 ] && D8_MODE="--debug"
"$BT/d8" "$D8_MODE" --min-api 26 --lib "$ANDROID_JAR" --output build/dex $(find build/classes -name '*.class') "$SHERPA_DEX_JAR"
( cd build/dex && zip -q -j ../unsigned.apk classes.dex )
SO_ZIP_FLAGS="-q -r"
[ "$UNCOMPRESSED_SO" = 1 ] && SO_ZIP_FLAGS="-q -0 -r"
if [ -n "${HM_ABI:-}" ]; then
  [ -d "$SHERPA_LIBS/lib/$HM_ABI" ] || { echo "missing $SHERPA_LIBS/lib/$HM_ABI (HM_ABI=$HM_ABI)" >&2; exit 1; }
  ( cd "$SHERPA_LIBS" && zip $SO_ZIP_FLAGS "$OLDPWD/build/unsigned.apk" "lib/$HM_ABI" -x '*.done' )
else
  ( cd "$SHERPA_LIBS" && zip $SO_ZIP_FLAGS "$OLDPWD/build/unsigned.apk" lib -x '*.done' )
fi

# 4. align + sign (16 KB page alignment for uncompressed .so, safe down to API 26)
[ -f "$KS" ] || keytool -genkeypair -keystore "$KS" -storepass:env KEYSTORE_PASS -keypass:env KEYSTORE_KEY_PASS \
  -alias hermes -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Hermes Mobile, O=omarqaterge" >/dev/null 2>&1
"$BT/zipalign" -f -P 16 4 build/unsigned.apk build/aligned.apk
"$BT/apksigner" sign --ks "$KS" --ks-pass env:KEYSTORE_PASS --key-pass env:KEYSTORE_KEY_PASS \
  --out build/hermes-mobile.apk build/aligned.apk
"$BT/apksigner" verify build/hermes-mobile.apk
ls -la build/hermes-mobile.apk
