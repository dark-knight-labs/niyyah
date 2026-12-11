#!/usr/bin/env bash
# Run the real-Mac end-to-end suite for Niyyah Capture from the jump host.
#
#   e2e/run-mac.sh              sync, build the e2e app (release profile), run every test, fetch results
#   e2e/run-mac.sh fast [ids]   same with the quick-link profile (for iterating); optional test id prefixes
#   e2e/run-mac.sh test [ids]   run tests against the e2e app already built
#   e2e/run-mac.sh release      build the release .app/.dmg, run the packaging checks
#   e2e/run-mac.sh cheap        cargo test + clippy (Mac), node --test (here)
#   e2e/run-mac.sh install      sync, build the release .app/.dmg, verify its signature, then replace
#                               /Applications/Niyyah Capture.app: quit it, swap, register, relaunch, check it stays up
#
# The Mac (ssh host $MAC, default macbook-air) builds in ~/niyyah-build/menubar and keeps the test app and its
# output in ~/niyyah-e2e. The test app has its own bundle id (bd.burak.niyyah.menubar.e2e), its own data folder,
# an in-memory token and no global shortcuts; the installed Niyyah Capture and its data are never touched.
# `install` is the one mode that changes the installed app, and only its bundle in /Applications: the Keychain
# token and the app data folder (tasks, queues, settings) are never read, moved or deleted, so the new build
# picks them up as they are. Every mode first checks that the Mac answers (5 s), and stops with exit 3 if not.
set -euo pipefail

MAC="${MAC:-macbook-air}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$HERE")"
REMOTE="niyyah-build/menubar"
TARGET="aarch64-apple-darwin"
RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M%S)}"
mode="${1:-all}"; shift || true

# Fail fast when the Mac is off the LAN/VPN, instead of hanging in rsync or ssh.
reach() {
  if ! ssh -o BatchMode=yes -o ConnectTimeout=5 "$MAC" true 2>/dev/null; then
    echo "run-mac: $MAC is not reachable (ssh, 5 s). Nothing was changed; run this again once it is back." >&2
    exit 3
  fi
}

sync() {
  rsync -a --delete --exclude 'target' --exclude 'target-e2e' --exclude 'gen' --exclude 'e2e/results' \
    --exclude '.DS_Store' "$APP_DIR/" "$MAC:$REMOTE/"
}

# $1 = cargo profile (release | e2e-fast)
build_e2e() {
  ssh "$MAC" bash -s -- "$1" "$REMOTE" "$TARGET" <<'EOS'
set -euo pipefail
source ~/.cargo/env 2>/dev/null || true
profile="$1"; cd ~/"$2"/src-tauri; target="$3"
export CARGO_TARGET_DIR="$PWD/target-e2e"
extra=()
[ "$profile" = release ] || extra=(-- --profile "$profile")
cargo tauri build --target "$target" --features e2e --config tauri.e2e.conf.json --bundles app ${extra[@]+"${extra[@]}"} 2>&1 | tail -25
mkdir -p ~/niyyah-e2e
rm -rf ~/niyyah-e2e/"Niyyah Capture E2E.app"
cp -R "target-e2e/$target/$profile/bundle/macos/Niyyah Capture E2E.app" ~/niyyah-e2e/
# LaunchServices caches Info.plist per path; a stale entry changed how the app activates in one run.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f ~/niyyah-e2e/"Niyyah Capture E2E.app"
codesign --verify --deep --strict ~/niyyah-e2e/"Niyyah Capture E2E.app" && echo "e2e app: ad-hoc signed, verified"
EOS
}

run_tests() {
  ssh "$MAC" "cd ~/$REMOTE/e2e/mac && python3 -B runner.py --run '$RUN_ID' $*" || status=$?
  mkdir -p "$HERE/results/$RUN_ID"
  rsync -a "$MAC:niyyah-e2e/results/$RUN_ID/" "$HERE/results/$RUN_ID/" || true
  echo "results: $HERE/results/$RUN_ID"
  return "${status:-0}"
}

build_release() {
  # pipefail: a failed build must not hide behind `tail` (install would then ship the previous bundle).
  ssh "$MAC" "set -eo pipefail; source ~/.cargo/env 2>/dev/null || true; cd ~/$REMOTE/src-tauri
    cargo tauri build --target $TARGET --bundles app,dmg 2>&1 | tail -12"
}

# Replace the installed app with the release bundle just built. Only /Applications/Niyyah Capture.app changes.
install_app() {
  ssh "$MAC" bash -s -- "$REMOTE" "$TARGET" <<'EOS'
set -euo pipefail
remote="$1"; target="$2"
name="Niyyah Capture"
bundle_id="bd.burak.niyyah.menubar"
src="$HOME/$remote/src-tauri/target/$target/release/bundle/macos/$name.app"
dest="/Applications/$name.app"
stage="/Applications/.$name.new-$$.app"
old="/Applications/.$name.old-$$.app"
running() { pgrep -f "$dest/Contents/MacOS/" >/dev/null; }
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

[ -d "$src" ] || { echo "install: no release bundle at $src" >&2; exit 1; }
[ "$(plutil -extract CFBundleIdentifier raw "$src/Contents/Info.plist")" = "$bundle_id" ] \
  || { echo "install: $src is not $bundle_id" >&2; exit 1; }
version="$(plutil -extract CFBundleShortVersionString raw "$src/Contents/Info.plist")"

# Ad-hoc signature (tauri.conf.json signingIdentity "-"). Re-sign only if it does not verify, keeping the
# entitlements (Apple Events, microphone) the build put in.
if ! codesign --verify --deep --strict "$src" 2>/dev/null; then
  echo "install: re-signing ad hoc"
  codesign --force --deep --sign - --preserve-metadata=entitlements,requirements,flags "$src"
fi
codesign --verify --deep --strict --verbose=1 "$src"

# Whatever happens below, a half-made staged copy is removed (the installed app is never touched by this).
cleanup() { if [ -d "$stage" ]; then rm -rf -- "$stage"; fi; }
trap cleanup EXIT

# Stage beside the target (same volume: the swap is two renames) and check the copy before anything is quit.
ditto "$src" "$stage"
codesign --verify --deep --strict "$stage" || { echo "install: the staged copy does not verify; the installed app is unchanged" >&2; exit 1; }

# Quit the running app: politely first (it saves tasks and focus state on quit), then TERM, then give up. It must
# be gone before the swap, or `open` would just bring the old process forward and look like a success.
if running; then
  osascript -e "tell application id \"$bundle_id\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do running || break; sleep 0.5; done
  if running; then
    pkill -TERM -f "$dest/Contents/MacOS/" || true
    for _ in $(seq 1 10); do running || break; sleep 0.5; done
  fi
  if running; then
    echo "install: Niyyah Capture did not quit; quit it from its menu and run this again (nothing was changed)" >&2
    exit 1
  fi
fi

# Swap; the previous bundle is kept aside until the new one is seen running, and put back if it is not.
if [ -d "$dest" ]; then mv -- "$dest" "$old"; fi
if ! mv -- "$stage" "$dest"; then
  if [ -d "$old" ]; then mv -- "$old" "$dest"; fi
  echo "install: swap failed; the previous app was put back" >&2
  exit 1
fi
xattr -dr com.apple.quarantine "$dest" 2>/dev/null || true
"$lsregister" -f "$dest"
open -a "$dest"
for _ in $(seq 1 10); do running && break; sleep 0.5; done
sleep 3
if running; then
  if [ -d "$old" ]; then rm -rf -- "$old"; fi
  echo "installed: $name $version at $dest, running (pid $(pgrep -f "$dest/Contents/MacOS/" | head -1))"
else
  echo "install: $name $version did not stay up; putting the previous app back" >&2
  pkill -TERM -f "$dest/Contents/MacOS/" 2>/dev/null || true
  if [ -d "$old" ]; then
    rm -rf -- "$dest"
    mv -- "$old" "$dest"
    "$lsregister" -f "$dest"
    open -a "$dest" || true
  fi
  exit 1
fi
EOS
}

cheap() {
  ( cd "$APP_DIR" && node --test ui-tests/*.test.js 2>&1 | tail -12 )
  ssh "$MAC" "set -e; source ~/.cargo/env 2>/dev/null || true; cd ~/$REMOTE
    (cd core && cargo test --locked 2>&1 | grep -E 'test result|FAILED|panicked|error' )
    (cd src-tauri && cargo clippy --locked -- -D warnings 2>&1 | tail -4)
    (cd src-tauri && CARGO_TARGET_DIR=\$PWD/target-e2e cargo clippy --locked --features e2e -- -D warnings 2>&1 | tail -4)"
}

reach
case "$mode" in
  sync) sync ;;
  fast) sync; build_e2e e2e-fast; run_tests "$@" ;;
  test) sync; run_tests "$@" ;;
  build) sync; build_e2e release ;;
  release) sync; build_release; run_tests pkg. ;;
  cheap) sync; cheap ;;
  all) sync; cheap; build_e2e release; build_release; run_tests "$@" ;;
  install) sync; build_release; install_app ;;
  *) echo "unknown mode $mode" >&2; exit 2 ;;
esac
