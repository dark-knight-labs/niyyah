#!/usr/bin/env bash
# Browser run of the Overview items: a fresh SQLite dev DB (one user + the sample account), the API on the calendar
# fixture, a production build of the web app, then the Playwright spec. Results, logs and screenshots go to e2e/out.
#   apps/web/e2e/run.sh                 SKIP_BUILD=1 reuses .next; API_PORT / WEB_PORT change the ports; extra args or
#                                       E2E_ARGS="-g name" go to playwright
#   E2E_SHARD=3/10 apps/web/e2e/run.sh  runs only shard 3 of 10 (spec files balanced by e2e/timings.json, see shard.mjs)
#   E2E_SHARDS=4 apps/web/e2e/run.sh    builds once, then runs 4 isolated copies in parallel (own DB, API and web
#                                       server on API_PORT+i / WEB_PORT+i), one per shard, and merges the results
#   E2E_ENGINE=obscura apps/web/e2e/run.sh   drives Obscura (obscura serve, CDP) instead of Playwright's Chromium
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="$(dirname "$HERE")"
API="$(cd "$WEB/../api" && pwd)"
API_PORT="${API_PORT:-8017}"
WEB_PORT="${WEB_PORT:-3017}"
OUT="${E2E_OUT:-$HERE/out}"
APP_DIR="${E2E_APP_DIR:-$WEB}"  # the Next.js project next start serves (a local shard's rewritten copy)
SHARDS="${E2E_SHARDS:-1}"
ENGINE="${E2E_ENGINE:-chromium}"
EMAIL=e2e@niyyah.app
PASSWORD=e2e-pass-123
PW="$WEB/node_modules/.bin/playwright"

# The pass/fail table from one or more JSON reports: results_table <results.txt> <report.json>...
results_table() {
  node -e '
const [outFile, ...reports] = process.argv.slice(1);
const rows = [];
const walk = (s) => { for (const c of s.suites ?? []) walk(c); for (const spec of s.specs ?? []) for (const t of spec.tests) {
  const last = t.results[t.results.length - 1] ?? {}; rows.push([last.status === "passed" ? "PASS" : (last.status ?? "?").toUpperCase(), spec.title, `${((last.duration ?? 0) / 1000).toFixed(1)}s`]); } };
for (const f of reports) { try { walk(require(f)); } catch { rows.push(["MISSING", f, "-"]); } }
const lines = ["| result | test | time |", "|---|---|---|", ...rows.map((x) => `| ${x.join(" | ")} |`), "", `passed ${rows.filter((x) => x[0] === "PASS").length} / ${rows.length}`];
require("fs").writeFileSync(outFile, lines.join("\n") + "\n");
console.log(lines.join("\n"));
' "$@"
}

build_pid=""
wait_build() {
  [ -n "$build_pid" ] || return 0
  wait "$build_pid" || { tail -30 "$OUT/build.log"; exit 1; }
  build_pid=""
}

case "$ENGINE" in
  chromium) ;;
  obscura) command -v obscura >/dev/null || { echo "E2E_ENGINE=obscura needs obscura on PATH" >&2; exit 1; } ;;
  *) echo "E2E_ENGINE must be chromium or obscura" >&2; exit 1 ;;
esac

if [ -z "${E2E_CHILD:-}" ]; then
  rm -rf "$OUT" && mkdir -p "$OUT"
  if [ ! -x "$API/.venv/bin/python" ]; then
    if command -v uv >/dev/null; then
      uv venv -q "$API/.venv" && uv pip install -q -p "$API/.venv" -r "$API/requirements-dev.txt"
    else
      python3 -m venv "$API/.venv" && "$API/.venv/bin/pip" install -q -r "$API/requirements-dev.txt"
    fi
  fi
  [ -x "$PW" ] || (cd "$WEB" && npm ci)
  # Download Playwright's Chromium only when this version's build (and its headless shell) is not cached yet.
  if [ "$ENGINE" = chromium ] && ! node -e '
const path = require("path"), fs = require("fs"), os = require("os");
const { browsers } = JSON.parse(fs.readFileSync(path.join(process.argv[1], "node_modules/playwright-core/browsers.json"), "utf8"));
const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), ".cache", "ms-playwright");
const ok = browsers.filter((b) => b.name === "chromium" || b.name === "chromium-headless-shell")
  .every((b) => fs.existsSync(path.join(root, `${b.name.replace(/-/g, "_")}-${b.revision}`, "INSTALLATION_COMPLETE")));
process.exit(ok ? 0 : 1);' "$WEB"; then
    "$PW" install chromium > "$OUT/browser-install.log" 2>&1
  fi
  # The build runs while the DB is seeded and the API starts; next start waits for it (wait_build).
  if [ "${SKIP_BUILD:-}" != 1 ]; then
    (cd "$WEB" && NEXT_PUBLIC_API_URL="http://localhost:$API_PORT" npm run build > "$OUT/build.log" 2>&1) & build_pid=$!
  fi

  if [ "$SHARDS" -gt 1 ]; then
    wait_build
    # Each shard serves a copy of the build whose baked API URL points at that shard's API port (same length, 4 digits).
    pids=()
    for i in $(seq 1 "$SHARDS"); do
      dir="$OUT/shard-$i" api_port=$((API_PORT + i)) web_port=$((WEB_PORT + i))
      mkdir -p "$dir/web"
      for f in package.json next.config.ts tsconfig.json public node_modules; do ln -s "$WEB/$f" "$dir/web/$f"; done
      tar -C "$WEB" --exclude=.next/cache --exclude=.next/standalone -cf - .next | tar -C "$dir/web" -xf -
      grep -rlF "http://localhost:$API_PORT" "$dir/web/.next" | xargs -r sed -i "s#http://localhost:$API_PORT#http://localhost:$api_port#g"
      E2E_CHILD=1 E2E_SHARD="$i/$SHARDS" E2E_OUT="$dir" E2E_APP_DIR="$dir/web" API_PORT=$api_port WEB_PORT=$web_port \
        OBSCURA_PORT=$((9222 + i)) "$0" "$@" > "$dir/run.log" 2>&1 & pids+=($!)
    done
    status=0
    for i in "${!pids[@]}"; do
      n=$((i + 1))
      if wait "${pids[$i]}"; then echo "shard $n/$SHARDS passed"; else status=1; echo "shard $n/$SHARDS FAILED (see $OUT/shard-$n/run.log)"; tail -20 "$OUT/shard-$n/run.log"; fi
    done
    reports=()
    for i in $(seq 1 "$SHARDS"); do reports+=("$OUT/shard-$i/results.json"); done
    results_table "$OUT/results.txt" "${reports[@]}"
    exit $status
  fi
fi

mkdir -p "$OUT"
specs=()
if [ -n "${E2E_SHARD:-}" ]; then
  list="$(node "$HERE/shard.mjs" "$E2E_SHARD")"
  [ -n "$list" ] || { echo "shard $E2E_SHARD has no spec files"; echo '{"suites":[]}' > "$OUT/results.json"; exit 0; }
  while read -r f; do specs+=("e2e/${f//./\\.}\$"); done <<< "$list"
  echo "shard $E2E_SHARD: $(echo "$list" | tr '\n' ' ')"
fi
export APP_ENV=development STORAGE_BACKEND=db APP_TIMEZONE=Asia/Dhaka
export DATABASE_URL="sqlite+aiosqlite:///$OUT/e2e.db"
export CALENDAR_FIXTURE_FILE="$API/tests/fixtures/calendar.ics"
export CORS_ORIGINS="http://localhost:$WEB_PORT"

pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT

wait_for() { for _ in $(seq 1 600); do curl -sf -o /dev/null "$1" && return 0; sleep 0.2; done; echo "timed out waiting for $1" >&2; return 1; }

(cd "$API" && PYTHONPATH=. .venv/bin/python "$HERE/seed.py" "$EMAIL" "$PASSWORD") | tee "$OUT/seed.log"
(cd "$API" && exec .venv/bin/uvicorn app.main:app --port "$API_PORT" > "$OUT/api.log" 2>&1) & pids+=($!)
wait_build
(exec "$WEB/node_modules/.bin/next" start "$APP_DIR" -p "$WEB_PORT" > "$OUT/web.log" 2>&1) & pids+=($!)

browser_env=()
if [ "$ENGINE" = obscura ]; then
  OBSCURA_PORT="${OBSCURA_PORT:-9222}"
  (exec obscura serve --port "$OBSCURA_PORT" --allow-private-network > "$OUT/obscura.log" 2>&1) & pids+=($!)
  wait_for "http://127.0.0.1:$OBSCURA_PORT/json/version"
  browser_env=(E2E_CDP_URL="http://127.0.0.1:$OBSCURA_PORT")
fi
wait_for "http://localhost:$API_PORT/health"
wait_for "http://localhost:$WEB_PORT/login"

cd "$WEB"
set +e
# shellcheck disable=SC2086  # E2E_ARGS is split on purpose
env "${browser_env[@]}" E2E_OUT="$OUT" E2E_WEB_URL="http://localhost:$WEB_PORT" E2E_API_URL="http://localhost:$API_PORT" \
  E2E_EMAIL="$EMAIL" E2E_PASSWORD="$PASSWORD" "$PW" test -c e2e/playwright.config.ts ${E2E_ARGS:-} "${specs[@]}" "$@"
status=$?
set -e

results_table "$OUT/results.txt" "$OUT/results.json"
exit $status
