"""The tests. See lib.py for the driver and the meaning of each layer."""
import json
import os
import time

import lib
from lib import check, test

SOAK_MINUTES = 30


@test("harness.smoke", "native")
def harness_smoke(c):
    a = c.app.start(api=c.api)
    s = a.state()
    c.note(state=s, native=a.native(), tray=a.call("/tray"), console=a.console())
    check(s["identifier"] == lib.IDENT, "wrong bundle id", got=s["identifier"])
    check(s["data_dir"].endswith(lib.IDENT), "wrong data dir", got=s["data_dir"])
    check(a.js("1+1") == 2, "eval")
    check(a.js_async("window.__TAURI__.core.invoke('awake_millis')").get("ok") is not None, "ipc")
    a.open_panel()
    path, info = a.snap("smoke")
    c.note(snap=info, after=a.state()["windows"]["main"], dom=a.js("({ih:innerHeight,iw:innerWidth,dpr:devicePixelRatio,widget:get('widget').getBoundingClientRect().toJSON()})"))
