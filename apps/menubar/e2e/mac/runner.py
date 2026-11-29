#!/usr/bin/env python3
"""Runs the end-to-end tests against the real e2e build on this Mac.

    python3 runner.py --run <id> [prefix ...]     e.g.  runner.py --run x owner. timer.

Each test is a function registered with @test(id, layer). Results go to ~/niyyah-e2e/results/<run>/:
summary.json, summary.txt, one evidence JSON per test, app.log, snapshots. Exit code 1 if any test failed."""
import argparse
import json
import os
import sys
import time
import traceback

import lib

TESTS = lib.TESTS


class Ctx:
    """What a test gets: the app, the fake API, and a place for evidence."""

    def __init__(self, app, api, results, helpers):
        self.app, self.api, self.results, self.helpers = app, api, results, helpers
        self.evidence = {}

    def note(self, **facts):
        self.evidence.update(facts)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", required=True)
    parser.add_argument("--soak-minutes", type=float, default=30)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("prefixes", nargs="*")
    args = parser.parse_args()

    import tests  # noqa: F401  (registers the tests)
    import tests_matrix  # noqa: F401
    import tests_pkg  # noqa: F401
    tests.SOAK_MINUTES = args.soak_minutes

    chosen = [t for t in TESTS if (any(t["id"].startswith(p) for p in args.prefixes) if args.prefixes else not t["slow"])]
    if args.list:
        for t in TESTS:
            print(t["id"], t["layer"], "(slow)" if t["slow"] else "")
        return 0
    results = os.path.join(lib.E2E_HOME, "results", args.run)
    os.makedirs(results, exist_ok=True)
    stale = lib.running_e2e_pids()
    if stale:
        print("stopping a leftover test app:", stale)
        for pid in stale:
            if lib._is_e2e_process(pid):
                os.kill(pid, 9)
        time.sleep(0.5)

    api = lib.FakeApi()
    app = lib.App(results)
    helpers = lib.Helpers()
    summary = []
    started = time.time()
    try:
        for t in chosen:
            ctx = Ctx(app, api, results, helpers)
            api.reset()
            began = time.time()
            status, error = "PASS", ""
            try:
                t["fn"](ctx)
            except lib.Fail as failure:
                status, error = "FAIL", str(failure)
            except Exception:
                status, error = "ERROR", traceback.format_exc()[-1500:]
            if status != "PASS" and app.pid:
                # What the popup looked like when it failed: a picture and its layout.
                try:
                    app.snap("FAILED-" + t["id"])
                    ctx.note(failed_layout=app.js(tests.LAYOUT), failed_state=app.js(
                        "({panelOpen,pinned,focus:focus&&{state:focus.state,paused:focus.paused},picker:pickerTaskId,sizeLocked,"
                        "body:[document.querySelector('.widget-body').scrollTop,document.querySelector('.widget-body').clientHeight,document.querySelector('.widget-body').scrollHeight],"
                        "scroll:[scrollY,document.documentElement.scrollTop,document.body.scrollTop,get('widget').scrollTop,document.querySelector('main').scrollTop]})"),
                        failed_native=app.native()["frame"])
                except Exception as error:
                    ctx.note(failed_snapshot_error=str(error)[:300])
            try:
                helpers.restore()
            except Exception:
                pass
            row = {"id": t["id"], "layer": t["layer"], "result": status, "seconds": round(time.time() - began, 1), "error": error}
            summary.append(row)
            with open(os.path.join(results, t["id"] + ".json"), "w") as f:
                json.dump({**row, "evidence": ctx.evidence}, f, indent=1, default=str)
            print("%-5s %-44s %-8s %5.1fs  %s" % (status, t["id"], t["layer"], row["seconds"], error[:260].replace("\n", " ")), flush=True)
    finally:
        app.stop()
        api.close()
    counts = {k: sum(1 for r in summary if r["result"] == k) for k in ("PASS", "FAIL", "ERROR")}
    with open(os.path.join(results, "summary.json"), "w") as f:
        json.dump({"run": args.run, "counts": counts, "seconds": round(time.time() - started), "tests": summary}, f, indent=1)
    with open(os.path.join(results, "summary.txt"), "w") as f:
        for r in summary:
            f.write("%-5s %-44s %-8s %s\n" % (r["result"], r["id"], r["layer"], r["error"][:200].replace("\n", " ")))
        f.write("\n%s in %ds\n" % (counts, time.time() - started))
    print(counts, "in %ds" % (time.time() - started))
    return 0 if counts["FAIL"] == 0 and counts["ERROR"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
