"""Packaging checks on the release build (the .app and .dmg the owner installs). No app is launched."""
import glob
import hashlib
import os
import plistlib
import subprocess

import lib
from lib import check, test

BUNDLE = os.path.join(lib.HOME, "niyyah-build", "menubar", "src-tauri", "target", "aarch64-apple-darwin", "release", "bundle")
RELEASE_APP = os.path.join(BUNDLE, "macos", "Niyyah Capture.app")
# Strings only the test harness has (src-tauri/src/e2e.rs).
HARNESS_MARKS = [b"NIYYAH_E2E_PORT", b"NIYYAH_E2E_KEY", b"NIYYAH_E2E_TOKEN", b"X-E2E-Key"]


def run(*cmd):
    done = subprocess.run(cmd, capture_output=True, text=True)
    return done.returncode, (done.stdout + done.stderr).strip()


@test("pkg.release_binary_has_no_test_harness", "native", slow=True)
def pkg_no_harness(c):
    release = open(os.path.join(RELEASE_APP, "Contents", "MacOS", "niyyah-capture"), "rb").read()
    harness = open(lib.APP_BIN, "rb").read()
    found = [m.decode() for m in HARNESS_MARKS if m in release]
    control = [m.decode() for m in HARNESS_MARKS if m in harness]
    c.note(release_bytes=len(release), found=found, marks_in_test_build=control)
    check(len(control) == len(HARNESS_MARKS), "the marks must exist in the test build, or this check proves nothing", control=control)
    check(not found, "the release binary carries the test harness", found=found)


@test("pkg.app_and_dmg_are_signed_and_intact", "native", slow=True)
def pkg_bundle(c):
    with open(os.path.join(RELEASE_APP, "Contents", "Info.plist"), "rb") as f:
        info = plistlib.load(f)
    code, out = run("codesign", "--verify", "--deep", "--strict", RELEASE_APP)
    check(code == 0, "codesign does not verify the app", out=out)
    check(info["CFBundleIdentifier"] == "bd.burak.niyyah.menubar", "bundle id", got=info["CFBundleIdentifier"])
    dmgs = sorted(glob.glob(os.path.join(BUNDLE, "dmg", "*.dmg")), key=os.path.getmtime)
    check(dmgs, "no dmg was built")
    dmg = dmgs[-1]
    check(os.path.getmtime(dmg) >= os.path.getmtime(os.path.join(RELEASE_APP, "Contents", "MacOS", "niyyah-capture")) - 1, "the dmg is older than the app")
    code, out = run("hdiutil", "verify", dmg)
    check(code == 0, "hdiutil does not verify the dmg", out=out[-400:])
    digest = hashlib.sha256(open(dmg, "rb").read()).hexdigest()
    c.note(version=info["CFBundleShortVersionString"], dmg=dmg, size=os.path.getsize(dmg), sha256=digest, signature=run("codesign", "-dv", RELEASE_APP)[1][:400])
    print("dmg", dmg, os.path.getsize(dmg), digest)
