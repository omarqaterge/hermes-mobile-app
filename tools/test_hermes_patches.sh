#!/bin/bash
# Checks hermes/patches against Hermes: they must apply to the pinned build (web/vendor/hermes-shared/.hermes-commit,
# the one the app is made for), and we report how they fare on upstream main (a heads-up for the next update).
# Usage: tools/test_hermes_patches.sh [hermes-agent clone]   (clones NousResearch/hermes-agent if none is given)
set -euo pipefail
export GIT_TERMINAL_PROMPT=0
REAL_RM=rm
for _p in /bin/rm /usr/bin/rm; do [ -x "$_p" ] && { REAL_RM=$_p; break; }; done
here=$(cd "$(dirname "$0")/.." && pwd)
pin=$(cat "$here/web/vendor/hermes-shared/.hermes-commit")
src=${1:-}
clone_tmp=
patch_paths=()
while IFS= read -r _p; do
  [ -n "$_p" ] && patch_paths+=("$_p")
done < <(sed -n 's|^diff --git a/\(.*\) b/.*|\1|p; s|^diff --git a/.* b/\(.*\)|\1|p' "$here/hermes/patches"/*.patch | sort -u)
if [ -z "$src" ]; then
  # Fetch only the two commits needed (the pinned commit and upstream main) with --filter=blob:none, then
  # sparse-checkout only the files touched by hermes/patches/*.patch. That downloads a few dozen blobs in
  # one batch instead of two full ~186 MB trees, while keeping every patched file local so GIT_NO_LAZY_FETCH=1
  # inside phone/hermes-patches.sh never triggers per-file fetches. Fetching a commit by id takes its full id,
  # which phone/bootstrap.sh has (tools/test_bootstrap_pin.sh keeps the two pins the same).
  full=$(sed -n 's/^HERMES_COMMIT=\([0-9a-f]\{40\}\).*/\1/p' "$here/phone/bootstrap.sh")
  clone_tmp=$(mktemp -d)
  src=$clone_tmp/hermes-agent
  git init -q "$src"
  git -C "$src" remote add origin https://github.com/NousResearch/hermes-agent.git
  GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o ConnectTimeout=10}" \
    git -C "$src" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 \
    fetch -q --no-tags --depth=1 --filter=blob:none origin "$full" +refs/heads/main:refs/remotes/origin/main
fi
work=$(mktemp -d)
# The temporary clone goes too; a clone given on the command line is kept.
trap 'git -C "$src" worktree remove --force "$work/pinned" 2>/dev/null; git -C "$src" worktree remove --force "$work/main" 2>/dev/null; "$REAL_RM" -rf "$work"; [ -z "$clone_tmp" ] || "$REAL_RM" -rf "$clone_tmp"' EXIT
script="$here/phone/hermes-patches.sh"

add_worktree() {
  if [ -n "$clone_tmp" ] && [ "${#patch_paths[@]}" -gt 0 ]; then
    git -C "$src" worktree add -q --no-checkout --detach "$1" "$2"
    git -C "$1" sparse-checkout init --no-cone
    git -C "$1" sparse-checkout set -- "${patch_paths[@]}"
    GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o ConnectTimeout=10}" \
      git -C "$1" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 checkout -q
  else
    git -C "$src" worktree add -q --detach "$1" "$2"
  fi
}

add_worktree "$work/pinned" "$pin"
echo "pinned Hermes $pin:"
HERMES_AGENT_DIR="$work/pinned" bash "$script" apply "$here/hermes/patches"
HERMES_AGENT_DIR="$work/pinned" bash "$script" status "$here/hermes/patches" | grep -qv '^\(applied\|upstream\) ' \
  && { echo "FAIL: not every patch is in after apply" >&2; exit 1; }
HERMES_AGENT_DIR="$work/pinned" bash "$script" revert "$here/hermes/patches" >/dev/null
[ -z "$(git -C "$work/pinned" status --porcelain)" ] || { echo "FAIL: revert left changes behind" >&2; exit 1; }
echo "OK: the patches apply to the pinned Hermes and revert cleanly"

# Verify unknown "From <sha>" commits (local patches not in upstream history) are classified cleanly without
# hanging or failing, while a real ancestor commit still reports "upstream".
mkdir -p "$work/synth-repo" "$work/synth-patches"
git -C "$work/synth-repo" init -q
git -C "$work/synth-repo" config user.name test
git -C "$work/synth-repo" config user.email test@example.com
printf 'line1\n' > "$work/synth-repo/a.txt"
git -C "$work/synth-repo" add a.txt
git -C "$work/synth-repo" commit -q -m "base"
base_sha=$(git -C "$work/synth-repo" rev-parse HEAD)
cat > "$work/synth-patches/0001-unknown-sha.patch" <<'EOF'
From 0123456789abcdef0123456789abcdef01234567 Mon Sep 17 00:00:00 2001
From: Test <test@example.com>
Date: Thu, 1 Jan 1970 00:00:00 +0000
Subject: [PATCH] local patch with unknown commit sha

---
 a.txt | 1 +
 1 file changed, 1 insertion(+)

diff --git a/a.txt b/a.txt
index a29bdeb..c0d0fb4 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1,2 @@
 line1
+line2
EOF
cat > "$work/synth-patches/0002-ancestor-sha.patch" <<EOF
From $base_sha Mon Sep 17 00:00:00 2001
From: Test <test@example.com>
Date: Thu, 1 Jan 1970 00:00:00 +0000
Subject: [PATCH] upstream ancestor commit

---
 a.txt | 1 +
 1 file changed, 1 insertion(+)

diff --git a/a.txt b/a.txt
index a29bdeb..c0d0fb4 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1,2 @@
 line1
+line2
EOF
st=$(HERMES_AGENT_DIR="$work/synth-repo" bash "$script" status "$work/synth-patches")
printf '%s\n' "$st" | grep -qx 'pending 0001-unknown-sha.patch' || { echo "FAIL: unknown sha not pending: $st" >&2; exit 1; }
printf '%s\n' "$st" | grep -qx 'upstream 0002-ancestor-sha.patch' || { echo "FAIL: ancestor sha not upstream: $st" >&2; exit 1; }
HERMES_AGENT_DIR="$work/synth-repo" bash "$script" apply "$work/synth-patches" >/dev/null
st=$(HERMES_AGENT_DIR="$work/synth-repo" bash "$script" status "$work/synth-patches")
printf '%s\n' "$st" | grep -qx 'applied 0001-unknown-sha.patch' || { echo "FAIL: unknown sha not applied: $st" >&2; exit 1; }
HERMES_AGENT_DIR="$work/synth-repo" bash "$script" revert "$work/synth-patches" >/dev/null
[ -z "$(git -C "$work/synth-repo" status --porcelain)" ] || { echo "FAIL: synth revert left changes behind" >&2; exit 1; }
echo "OK: unknown From <sha> patches classify, apply and revert cleanly"

# A clone given on the command line is never made shallow; a temp clone already fetched origin/main above.
if [ -z "$clone_tmp" ]; then
  if command -v timeout >/dev/null 2>&1; then
    timeout 20 bash -c 'GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o ConnectTimeout=10}" git -C "$1" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 fetch -q --no-tags origin main' _ "$src" 2>/dev/null || true
  else
    GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o ConnectTimeout=10}" \
      git -C "$src" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=15 \
      fetch -q --no-tags origin main 2>/dev/null || true
  fi
fi
add_worktree "$work/main" origin/main
echo "upstream main $(git -C "$work/main" rev-parse --short HEAD) (information only):"
HERMES_AGENT_DIR="$work/main" bash "$script" status "$here/hermes/patches" || true
