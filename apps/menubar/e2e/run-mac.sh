#!/usr/bin/env bash
# Run the real-Mac end-to-end suite for Niyyah Capture from the jump host.
#
#   e2e/run-mac.sh              sync, build the e2e app (release profile), run every test, fetch results
#   e2e/run-mac.sh fast [ids]   same with the quick-link profile (for iterating); optional test id prefixes
#   e2e/run-mac.sh test [ids]   run tests against the e2e app already built
#   e2e/run-mac.sh release      build the release .app/.dmg, run the packaging checks
#   e2e/run-mac.sh cheap        cargo test + clippy (Mac), node --test (here)
#
# The Mac (ssh host $MAC, default macbook-air) builds in ~/niyyah-build/menubar and keeps the test app and its
# output in ~/niyyah-e2e. The test app has its own bundle id (bd.burak.niyyah.menubar.e2e), its own data folder,
# an in-memory token and no global shortcuts; the installed Niyyah Capture and its data are never touched.
set -euo pipefail

MAC="${MAC:-macbook-air}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(dirname "$HERE")"
REMOTE="niyyah-build/menubar"
TARGET="aarch64-apple-darwin"
RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M%S)}"
mode="${1:-all}"; shift || true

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
  ssh "$MAC" "set -e; source ~/.cargo/env 2>/dev/null || true; cd ~/$REMOTE/src-tauri
    cargo tauri build --target $TARGET --bundles app,dmg 2>&1 | tail -12"
}

cheap() {
  ( cd "$APP_DIR" && node --test ui-tests/*.test.js 2>&1 | tail -12 )
  ssh "$MAC" "set -e; source ~/.cargo/env 2>/dev/null || true; cd ~/$REMOTE
    (cd core && cargo test --locked 2>&1 | grep -E 'test result|FAILED|panicked|error' )
    (cd src-tauri && cargo clippy --locked -- -D warnings 2>&1 | tail -4)
    (cd src-tauri && CARGO_TARGET_DIR=\$PWD/target-e2e cargo clippy --locked --features e2e -- -D warnings 2>&1 | tail -4)"
}

case "$mode" in
  sync) sync ;;
  fast) sync; build_e2e e2e-fast; run_tests "$@" ;;
  test) sync; run_tests "$@" ;;
  build) sync; build_e2e release ;;
  release) sync; build_release; run_tests pkg. ;;
  cheap) sync; cheap ;;
  all) sync; cheap; build_e2e release; build_release; run_tests "$@" ;;
  *) echo "unknown mode $mode" >&2; exit 2 ;;
esac
