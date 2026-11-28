"""Driver for the real-Mac end-to-end suite: starts the e2e build of Niyyah Capture, talks to its control
server (src-tauri/src/e2e.rs), runs a fake Niyyah API on 127.0.0.1. Standard library only (macOS python3)."""
import json
import os
import shutil
import signal
import struct
import subprocess
import threading
import time
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

IDENT = "bd.burak.niyyah.menubar.e2e"
HOME = os.path.expanduser("~")
E2E_HOME = os.path.join(HOME, "niyyah-e2e")
APP_PATH = os.path.join(E2E_HOME, "Niyyah Capture E2E.app")
APP_BIN = os.path.join(APP_PATH, "Contents", "MacOS", "niyyah-capture")
DATA_DIR = os.path.join(HOME, "Library", "Application Support", IDENT)
# Everything macOS keeps for the test app's bundle id. Only these paths are ever deleted.
STATE_DIRS = [
    DATA_DIR,
    os.path.join(HOME, "Library", "WebKit", IDENT),
    os.path.join(HOME, "Library", "Caches", IDENT),
    os.path.join(HOME, "Library", "HTTPStorages", IDENT),
    os.path.join(HOME, "Library", "Saved Application State", IDENT + ".savedState"),
]
FAKE_TOKEN = "nyd_E2E0FAKE0TOKEN0not0a0real0one0AbCdEf"
KEY = "e2e-" + str(os.getpid())


TESTS = []


def test(ident, layer, slow=False):
    """Register a test. layer = how the app was driven: 'nsevent' = native AppKit events delivered in-process
    to the real window; 'dom' = the real WKWebView page and real IPC, driven by evaluateJavaScript; 'ipc' = a
    Tauri command from a real window; 'native' = AppKit, file or binary facts; 'sim' = a scripted screen or
    clock inside the real app."""
    def register(fn):
        TESTS.append({"id": ident, "layer": layer, "fn": fn, "slow": slow})
        return fn
    return register


class Fail(AssertionError):
    pass


def check(condition, message, **evidence):
    if not condition:
        raise Fail(message + (" | " + json.dumps(evidence, default=str)[:1500] if evidence else ""))


# ---- fake Niyyah API (docs/capture-api.md) ---------------------------------------------------------------

class FakeApi:
    """POST /api/v1/vault/items and GET /api/v1/capture/options, with scripted failures. Every request is kept."""

    def __init__(self):
        self.requests = []
        self.items = {}          # client_id -> item
        self.script = []         # status codes to answer the next POSTs with (then normal)
        self.options_status = 200
        self.valid_token = FAKE_TOKEN
        self.streams = [
            {"slug": "alpha", "name": "Alpha Stream", "color": "violet", "products": []},
            {"slug": "beta", "name": "Beta Stream", "color": "rose",
             "products": [{"slug": "cart", "name": "Cart"}, {"slug": "search", "name": "Search"}, {"slug": "admin", "name": "Admin"}]},
            {"slug": "gamma", "name": "Gamma Stream", "color": "teal", "products": [{"slug": "one", "name": "One"}]},
        ]
        api = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def _reply(self, status, body):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _record(self, body):
                api.requests.append({"t": time.time(), "method": self.command, "path": self.path,
                                     "auth": self.headers.get("Authorization"), "body": body,
                                     "raw_headers": dict(self.headers)})

            def do_GET(self):
                self._record(None)
                if self.headers.get("Authorization") != "Bearer " + api.valid_token:
                    return self._reply(401, {"detail": "bad token"})
                if self.path.startswith("/api/v1/capture/options"):
                    if api.options_status != 200:
                        return self._reply(api.options_status, {"detail": "scripted"})
                    return self._reply(200, {"streams": api.streams, "blocks": [], "products": [], "day": "weekday"})
                self._reply(403, {"detail": "not for device tokens"})

            def do_POST(self):
                raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                try:
                    body = json.loads(raw)
                except ValueError:
                    body = {"_raw": raw.decode("utf-8", "replace")}
                self._record(body)
                if self.headers.get("Authorization") != "Bearer " + api.valid_token:
                    return self._reply(401, {"detail": "bad token"})
                if self.path != "/api/v1/vault/items":
                    return self._reply(403, {"detail": "not for device tokens"})
                if api.script:
                    status = api.script.pop(0)
                    if status != 200:
                        return self._reply(status, {"detail": "scripted"})
                if body.get("stream") not in [s["slug"] for s in api.streams] or not str(body.get("text", "")).strip():
                    return self._reply(422, {"detail": "unknown stream or empty text"})
                client_id = body.get("client_id")
                if client_id and client_id in api.items:
                    return self._reply(200, api.items[client_id])
                item = {"id": len(api.items) + 1, **body}
                api.items[client_id or "anon-%d" % len(api.items)] = item
                self._reply(201, item)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_address[1]
        self.url = "http://127.0.0.1:%d" % self.port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def posts(self):
        return [r for r in self.requests if r["method"] == "POST"]

    def reset(self):
        self.requests.clear()
        self.items.clear()
        self.script.clear()
        self.options_status = 200
        self.valid_token = FAKE_TOKEN

    def close(self):
        self.server.shutdown()
        self.server.server_close()


# ---- PNG reading (for WKWebView snapshots) ---------------------------------------------------------------

def read_png(path):
    """Returns (width, height, rows) with rows of RGBA tuples. 8-bit RGB/RGBA, non-interlaced only."""
    data = open(path, "rb").read()
    check(data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG")
    pos, chunks, header = 8, [], None
    while pos < len(data):
        length, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + length]
        if kind == b"IHDR":
            header = struct.unpack(">IIBBBBB", body)
        elif kind == b"IDAT":
            chunks.append(body)
        pos += 12 + length
    width, height, depth, color, _, _, interlace = header
    check(depth == 8 and color in (2, 6) and interlace == 0, "unsupported PNG", header=header)
    bpp = 4 if color == 6 else 3
    raw = zlib.decompress(b"".join(chunks))
    stride = width * bpp
    rows, previous = [], bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        kind = raw[start]
        line = bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b = previous[i]
            c = previous[i - bpp] if i >= bpp else 0
            if kind == 1:
                line[i] = (line[i] + a) & 255
            elif kind == 2:
                line[i] = (line[i] + b) & 255
            elif kind == 3:
                line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append(bytes(line))
        previous = line
    return width, height, bpp, rows


def png_pixel(png, x, y):
    width, height, bpp, rows = png
    x, y = max(0, min(width - 1, int(x))), max(0, min(height - 1, int(y)))
    px = rows[y][x * bpp:x * bpp + bpp]
    return tuple(px) + ((255,) if bpp == 3 else ())


# ---- the app --------------------------------------------------------------------------------------------

class App:
    def __init__(self, results_dir, port=47611):
        self.results = results_dir
        self.port = port
        self.pid = None
        self.log_path = os.path.join(results_dir, "app.log")
        self.launches = 0

    # -- lifecycle
    def wipe_state(self):
        for path in STATE_DIRS:
            assert IDENT in path and path.startswith(HOME + "/Library/"), path
            shutil.rmtree(path, ignore_errors=True)

    def start(self, fresh=True, api=None, env=None, token=True, welcomed=True, settings=True):
        """Launch through LaunchServices (`open`), like a user would. fresh = wipe the test app's own state."""
        self.stop()
        if fresh:
            self.wipe_state()
        if api is not None and settings:
            os.makedirs(DATA_DIR, exist_ok=True)
            with open(os.path.join(DATA_DIR, "settings.json"), "w") as f:
                json.dump({"server_url": api.url}, f)
        self.launches += 1
        cmd = ["open", "-n", "-g", APP_PATH, "--stdout", self.log_path, "--stderr", self.log_path,
               "--env", "NIYYAH_E2E_PORT=%d" % self.port, "--env", "NIYYAH_E2E_KEY=" + KEY, "--env", "RUST_LOG=info"]
        if token:
            cmd += ["--env", "NIYYAH_E2E_TOKEN=" + FAKE_TOKEN]
        for name, value in (env or {}).items():
            cmd += ["--env", "%s=%s" % (name, value)]
        subprocess.run(cmd, check=True)
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                self.pid = self.call("/ping")["pid"]
                break
            except Exception:
                time.sleep(0.25)
        else:
            raise Fail("the e2e app did not start (no control server); see app.log")
        self.wait("document.readyState === 'complete' && typeof tasks !== 'undefined'", 15)
        if welcomed and fresh:
            # First-run note: its own test opens it; everywhere else it is marked as seen, as after one use.
            self.js("(localStorage.setItem('niyyah-focus-welcomed','1'), 1)")
        time.sleep(0.6)
        return self

    def stop(self):
        if not self.pid:
            return
        pid, self.pid = self.pid, None
        try:
            self.raw("/act?name=quit", b"")
        except Exception:
            pass
        for _ in range(40):
            if not _alive(pid):
                return
            time.sleep(0.1)
        if _is_e2e_process(pid):
            os.kill(pid, signal.SIGKILL)   # only ever the test app's own pid
            time.sleep(0.3)

    def kill(self):
        """Hard kill (no clean shutdown), as in a crash or power loss."""
        pid, self.pid = self.pid, None
        if pid and _is_e2e_process(pid):
            os.kill(pid, signal.SIGKILL)
            for _ in range(30):
                if not _alive(pid):
                    break
                time.sleep(0.1)

    # -- control server
    def raw(self, path, body=b"", timeout=12):
        request = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path), data=body, method="POST",
                                         headers={"X-E2E-Key": KEY, "Content-Type": "text/plain"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read())

    def call(self, path, body=None):
        data = b"" if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
        reply = self.raw(path, data)
        if "error" in reply:
            raise Fail("control %s: %s" % (path, reply["error"]))
        return reply["ok"]

    # -- JavaScript in a real window
    def js(self, expr, w="main"):
        """Evaluate an expression in the window; returns its JSON value. Exceptions are raised here."""
        source = "(()=>{try{return JSON.stringify({v:(%s)})}catch(e){return JSON.stringify({e:String(e&&e.stack||e)})}})()" % expr
        out = self.call("/eval?w=" + w, source.encode())
        if isinstance(out, str):
            out = json.loads(out) if out else {}
        if "e" in out:
            raise Fail("js error in %s: %s" % (w, out["e"]))
        return out.get("v")

    def js_async(self, expr, w="main", timeout=10):
        """Evaluate a promise-returning expression and wait for it. Returns {'ok': value} or {'err': text}."""
        ident = "p%d" % int(time.time() * 1e6)
        self.js("(Promise.resolve().then(()=>(%s)).then(v=>{__e2e.r['%s']={ok:v===undefined?null:v}},e=>{__e2e.r['%s']={err:String(e)}}),1)"
                % (expr, ident, ident), w)
        deadline = time.time() + timeout
        while time.time() < deadline:
            out = self.js("__e2e.r['%s']||null" % ident, w)
            if out is not None:
                return out
            time.sleep(0.05)
        raise Fail("promise did not settle: " + expr[:120])

    def wait(self, expr, timeout=6, w="main", message=None):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            try:
                last = self.js(expr, w)
                if last:
                    return last
            except Fail as error:
                last = str(error)
            time.sleep(0.1)
        raise Fail((message or "timed out waiting for: " + expr[:160]) + " (last: %r)" % (last,))

    def console(self, w="main"):
        return self.js("__e2e.log", w)

    # -- native
    def state(self):
        return self.call("/state")

    def native(self, w="main"):
        return self.call("/native?w=" + w)

    def act(self, name):
        return self.call("/act?name=" + name)

    def clock(self, add_ms):
        return self.call("/clock?add=%d" % add_ms)

    def fake(self, screen):
        return self.call("/fake", screen)

    def mouse(self, kind, x, y, w="main"):
        return self.call("/mouse?w=" + w, {"kind": kind, "x": x, "y": y})

    def key(self, code, chars="", mods=0, w="main"):
        return self.call("/key?w=" + w, {"code": code, "chars": chars, "mods": mods})

    def snap(self, name, w="main"):
        path = os.path.join(self.results, name + ".png")
        info = self.call("/snap?w=%s&path=%s" % (w, path.replace(" ", "%20")))
        return path, info

    # -- pointer helpers: real NSEvents at the centre of an element
    def center(self, selector, w="main"):
        box = self.js("(()=>{const e=document.querySelector(%s);if(!e)return null;e.scrollIntoView({block:'nearest'});"
                      "const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height,"
                      "hit:(()=>{const h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!h&&(h===e||e.contains(h)||h.contains(e))})()}})()"
                      % json.dumps(selector), w)
        check(box is not None, "no element " + selector)
        check(box["w"] > 0 and box["h"] > 0, "element has no size: " + selector, box=box)
        return box

    def click(self, selector, w="main"):
        """A native click: NSEvent mouse down + up through AppKit into the WKWebView."""
        box = self.center(selector, w)
        check(box["hit"], "element is covered or outside the window: " + selector, box=box)
        self.mouse("move", box["x"], box["y"], w)
        self.mouse("down", box["x"], box["y"], w)
        time.sleep(0.04)
        self.mouse("up", box["x"], box["y"], w)
        time.sleep(0.12)
        return box

    def drag(self, from_selector, to_selector, dy=0, w="main", steps=8):
        a, b = self.center(from_selector, w), self.center(to_selector, w)
        self.mouse("move", a["x"], a["y"], w)
        self.mouse("down", a["x"], a["y"], w)
        time.sleep(0.05)
        for i in range(1, steps + 1):
            self.mouse("drag", a["x"] + (b["x"] - a["x"]) * i / steps, a["y"] + (b["y"] + dy - a["y"]) * i / steps, w)
            time.sleep(0.03)
        mid = self.js("({dragging:!!document.querySelector('.task.dragging'),over:[...document.querySelectorAll('.task')].filter(r=>/over/.test(r.className)).map(r=>r.className)})", w)
        self.mouse("up", b["x"], b["y"] + dy, w)
        time.sleep(0.25)
        return mid

    # -- the panel
    def open_panel(self, pin=True):
        """Tray click (the tray handler's own function), then pin so a click elsewhere on the Mac cannot close it."""
        if not self.state()["windows"]["main"]["visible"]:
            self.act("tray_click")
        self.wait("panelOpen === true", 5)
        if pin and not self.js("pinned"):
            self.js("(changePin(true),1)")
        time.sleep(0.5)

    def data_file(self, name):
        path = os.path.join(DATA_DIR, name)
        if not os.path.exists(path):
            return None
        with open(path) as f:
            text = f.read()
        if name.endswith(".jsonl"):
            return [json.loads(line) for line in text.splitlines() if line.strip()]
        return json.loads(text)


def _alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _is_e2e_process(pid):
    """Never signal anything but the test app."""
    try:
        out = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout
    except Exception:
        return False
    return "Niyyah Capture E2E.app" in out


def running_e2e_pids():
    out = subprocess.run(["pgrep", "-f", "Niyyah Capture E2E.app/Contents/MacOS"], capture_output=True, text=True).stdout
    return [int(p) for p in out.split()]
