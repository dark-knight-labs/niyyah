//! Test harness for the real-Mac end-to-end suite (`apps/menubar/e2e`). Compiled ONLY with `--features e2e`;
//! a release build has none of it (`e2e/mac/runner.py` test `pkg.no_harness_in_release` checks the binary).
//!
//! What it is: a control server on 127.0.0.1 (port and key from the environment) that lets the test runner
//! - run JavaScript in a real window and read the result (WKWebView `evaluateJavaScript`, no IPC, so the
//!   Tauri ACL under test is untouched),
//! - read native facts (window frames, opacity, tray title and look, the awake clock),
//! - deliver native `NSEvent` mouse and key events to a window (in-process, so no Accessibility grant is
//!   needed; this is AppKit delivery into the real WKWebView, not a HID-level CGEvent),
//! - take a WKWebView snapshot (PNG),
//! - advance the awake clock, and replace what the focus watcher "sees" with a scripted screen.
//!
//! An e2e build also: keeps its token in memory (never the Keychain), registers no global shortcut, and has
//! its own bundle identifier and data folder (`tauri.e2e.conf.json`).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// A string that exists only in an e2e binary: the packaging test greps for it.
pub const MARKER: &str = "NIYYAH_E2E_HARNESS_ENABLED";

pub static TRAY_TITLE: Mutex<String> = Mutex::new(String::new());
pub static TRAY_SETS: AtomicU64 = AtomicU64::new(0);
pub static TRAY_LOOK: AtomicU8 = AtomicU8::new(0);
pub static TRAY_LOOK_CHANGES: AtomicU64 = AtomicU64::new(0);
pub static REMINDERS: Mutex<Vec<String>> = Mutex::new(Vec::new());
static FAKE: Mutex<Option<FakeScreen>> = Mutex::new(None);

#[derive(Deserialize, Clone)]
pub struct FakeWindow {
    pub app: String,
    pub bundle_id: String,
    #[serde(default)]
    pub title: String,
}

/// A scripted screen for the focus watcher: which windows exist, which one is in front, whether
/// Accessibility is "granted". `own` = the app's own window is in front.
#[derive(Deserialize, Clone)]
pub struct FakeScreen {
    #[serde(default)]
    pub trusted: bool,
    #[serde(default)]
    pub own: bool,
    pub front: Option<FakeWindow>,
    #[serde(default)]
    pub windows: Vec<FakeWindow>,
}

const OWN_PID: i32 = 1;

impl FakeScreen {
    /// A stable fake process id per bundle id.
    fn pid(&self, bundle_id: &str) -> Option<i32> {
        self.windows.iter().position(|w| w.bundle_id == bundle_id).map(|i| 1000 + i as i32)
    }

    pub fn list(&self) -> crate::window_focus::WindowList {
        let mut windows: Vec<crate::window_focus::WindowInfo> = Vec::new();
        for w in &self.windows {
            let title = if self.trusted { w.title.clone() } else { String::new() };
            if !windows.iter().any(|x| x.bundle_id == w.bundle_id && x.title == title) {
                windows.push(crate::window_focus::WindowInfo { app: w.app.clone(), bundle_id: w.bundle_id.clone(), title });
            }
        }
        crate::window_focus::WindowList { trusted: self.trusted, windows }
    }
}

impl niyyah_capture_core::focus::Screen for FakeScreen {
    fn running(&self, bundle_id: &str) -> Vec<i32> {
        self.pid(bundle_id).into_iter().collect()
    }
    fn front(&self) -> Option<i32> {
        if self.own {
            return Some(OWN_PID);
        }
        self.front.as_ref().map(|f| self.pid(&f.bundle_id).unwrap_or(999))
    }
    fn is_own(&self, pid: i32) -> bool {
        pid == OWN_PID
    }
    fn trusted(&self) -> bool {
        self.trusted
    }
    fn focused_title(&self, pid: i32) -> Option<String> {
        self.front.as_ref().filter(|f| self.pid(&f.bundle_id) == Some(pid)).map(|f| f.title.clone())
    }
    fn titles(&self, pid: i32) -> Vec<String> {
        self.windows.iter().filter(|w| self.pid(&w.bundle_id) == Some(pid)).map(|w| w.title.clone()).collect()
    }
}

pub fn fake_screen() -> Option<FakeScreen> {
    FAKE.lock().ok().and_then(|f| f.clone())
}

pub fn record_tray_title(title: &str) {
    if let Ok(mut t) = TRAY_TITLE.lock() {
        *t = title.to_string();
    }
    TRAY_SETS.fetch_add(1, Ordering::Relaxed);
}

pub fn record_tray_look(look: u8) {
    TRAY_LOOK.store(look, Ordering::Relaxed);
    TRAY_LOOK_CHANGES.fetch_add(1, Ordering::Relaxed);
}

pub fn record_reminder(title: &str) {
    if let Ok(mut r) = REMINDERS.lock() {
        r.push(title.to_string());
    }
}

/// Runs in every window before the page: keeps the console, uncaught errors and rejected promises.
pub const INIT_SCRIPT: &str = r#"(function () {
  if (window.__e2e) return;
  const log = [];
  window.__e2e = { log, r: {} };
  const text = a => { try { return typeof a === 'string' ? a : (a instanceof Error ? String(a) : JSON.stringify(a)); } catch (_) { return String(a); } };
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => { log.push({ level, t: Date.now(), text: args.map(text).join(' ') }); original(...args); };
  }
  window.addEventListener('error', e => log.push({ level: 'uncaught', t: Date.now(), text: String(e.message) + ' @' + e.filename + ':' + e.lineno }));
  window.addEventListener('unhandledrejection', e => log.push({ level: 'unhandledrejection', t: Date.now(), text: text(e.reason) }));
})();"#;

pub fn start(app: AppHandle) {
    let Ok(port) = std::env::var("NIYYAH_E2E_PORT").unwrap_or_default().parse::<u16>() else {
        log::warn!("{MARKER}: NIYYAH_E2E_PORT is not set, the control server is off");
        return;
    };
    let key = std::env::var("NIYYAH_E2E_KEY").unwrap_or_default();
    let listener = match TcpListener::bind(("127.0.0.1", port)) {
        Ok(l) => l,
        Err(e) => {
            log::error!("{MARKER}: cannot bind 127.0.0.1:{port}: {e}");
            return;
        }
    };
    log::info!("{MARKER}: control server on 127.0.0.1:{port}");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            let key = key.clone();
            std::thread::spawn(move || {
                let _ = serve(stream, &app, &key);
            });
        }
    });
}

fn serve(stream: TcpStream, app: &AppHandle, key: &str) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let (_method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or("/").to_string());
    let mut length = 0usize;
    let mut authed = false;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            match name.trim().to_ascii_lowercase().as_str() {
                "content-length" => length = value.trim().parse().unwrap_or(0),
                "x-e2e-key" => authed = !key.is_empty() && value.trim() == key,
                _ => {}
            }
        }
    }
    let mut body = vec![0u8; length.min(4 << 20)];
    reader.read_exact(&mut body)?;
    let body = String::from_utf8_lossy(&body).to_string();
    let (path, query) = target.split_once('?').unwrap_or((&target, ""));
    let arg = |name: &str| {
        query.split('&').filter_map(|pair| pair.split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v.replace("%20", " ").replace("%2F", "/"))
    };
    let reply = if !authed {
        json!({"error": "bad key"})
    } else {
        match handle(app, path, &arg, &body) {
            Ok(v) => json!({"ok": v}),
            Err(e) => json!({"error": e}),
        }
    };
    let text = reply.to_string();
    let mut stream = stream;
    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", text.len())?;
    stream.write_all(text.as_bytes())
}

fn handle(app: &AppHandle, path: &str, arg: &dyn Fn(&str) -> Option<String>, body: &str) -> Result<Value, String> {
    let label = arg("w").unwrap_or_else(|| "main".into());
    match path {
        "/ping" => Ok(json!({"marker": MARKER, "pid": std::process::id()})),
        "/eval" => eval(app, &label, body),
        "/state" => state(app),
        "/clock" => {
            let add: u64 = arg("add").and_then(|v| v.parse().ok()).unwrap_or(0);
            let clock = app.state::<crate::awake_clock::AwakeClock>();
            clock.advance(add);
            Ok(json!(clock.millis()))
        }
        "/fake" => {
            let screen: Option<FakeScreen> = serde_json::from_str(body).map_err(|e| e.to_string())?;
            *FAKE.lock().map_err(|e| e.to_string())? = screen;
            Ok(Value::Null)
        }
        "/act" => act(app, arg("name").as_deref().unwrap_or("")),
        "/mouse" => native::mouse(app, &label, serde_json::from_str(body).map_err(|e| e.to_string())?),
        "/key" => native::key(app, &label, serde_json::from_str(body).map_err(|e| e.to_string())?),
        "/snap" => native::snapshot(app, &label, &arg("path").ok_or("path missing")?),
        "/native" => native::window_facts(app, &label),
        "/tray" => native::tray_views(app),
        _ => Err(format!("unknown path {path}")),
    }
}

fn eval(app: &AppHandle, label: &str, js: &str) -> Result<Value, String> {
    let window = app.get_webview_window(label).ok_or_else(|| format!("no window {label}"))?;
    let (tx, rx) = mpsc::channel::<String>();
    let tx = Mutex::new(tx);
    window
        .eval_with_callback(js.to_string(), move |result| {
            if let Ok(tx) = tx.lock() {
                let _ = tx.send(result);
            }
        })
        .map_err(|e| e.to_string())?;
    let raw = rx.recv_timeout(Duration::from_secs(8)).map_err(|_| "eval timed out (no callback)".to_string())?;
    Ok(serde_json::from_str::<Value>(&raw).unwrap_or(Value::String(raw)))
}

fn state(app: &AppHandle) -> Result<Value, String> {
    let mut windows = serde_json::Map::new();
    for (label, w) in app.webview_windows() {
        let pos = w.outer_position().ok();
        let size = w.outer_size().ok();
        let inner = w.inner_size().ok();
        let scale = w.scale_factor().unwrap_or(1.0);
        let monitor = w.current_monitor().ok().flatten();
        windows.insert(
            label,
            json!({
                "visible": w.is_visible().unwrap_or(false),
                "focused": w.is_focused().unwrap_or(false),
                "scale": scale,
                "x": pos.map(|p| p.x), "y": pos.map(|p| p.y),
                "w": size.map(|s| s.width), "h": size.map(|s| s.height),
                "inner_w": inner.map(|s| s.width), "inner_h": inner.map(|s| s.height),
                "work": monitor.as_ref().map(|m| { let a = m.work_area(); json!({"x": a.position.x, "y": a.position.y, "w": a.size.width, "h": a.size.height, "scale": m.scale_factor()}) }),
            }),
        );
    }
    let tray_rect = app.tray_by_id("main").and_then(|t| t.rect().ok().flatten()).map(|r| format!("{r:?}"));
    Ok(json!({
        "windows": windows,
        "tray": {
            "title": TRAY_TITLE.lock().map(|t| t.clone()).unwrap_or_default(),
            "sets": TRAY_SETS.load(Ordering::Relaxed),
            "look": TRAY_LOOK.load(Ordering::Relaxed),
            "look_changes": TRAY_LOOK_CHANGES.load(Ordering::Relaxed),
            "attention": app.state::<crate::widget::Attention>().0.load(Ordering::Relaxed),
            "rect": tray_rect,
        },
        "reminders": REMINDERS.lock().map(|r| r.clone()).unwrap_or_default(),
        "awake_ms": app.state::<crate::awake_clock::AwakeClock>().millis(),
        "pinned": app.state::<crate::widget::PanelState>().pinned.load(Ordering::Relaxed),
        "data_dir": app.path().app_data_dir().map(|p| p.display().to_string()).unwrap_or_default(),
        "identifier": app.config().identifier.clone(),
        "pid": std::process::id(),
    }))
}

fn act(app: &AppHandle, name: &str) -> Result<Value, String> {
    let handle = app.clone();
    let name = name.to_string();
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let result = match name.as_str() {
            // The same function the tray's left click calls.
            "tray_click" => {
                let rect = handle.tray_by_id("main").and_then(|t| t.rect().ok().flatten());
                crate::widget::toggle_panel(&handle, rect.as_ref());
                Ok(())
            }
            // The same function the Option+Command+N handler calls.
            "hotkey_capture" => {
                crate::toggle_popover(&handle);
                Ok(())
            }
            "menu_show" => {
                crate::widget::show_panel(&handle, false);
                Ok(())
            }
            "menu_settings" => {
                crate::widget::show_panel(&handle, true);
                Ok(())
            }
            "flush" => {
                crate::flush_in_background(handle.state::<crate::Shared>().inner());
                Ok(())
            }
            // Bring the test app and its panel to the front (takes key focus from whoever is using the Mac).
            "activate" => {
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.set_focus();
                }
                Ok(())
            }
            "quit" => {
                handle.exit(0);
                Ok(())
            }
            other => Err(format!("unknown action {other}")),
        };
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(5)).map_err(|_| "action timed out".to_string())??;
    Ok(Value::Null)
}

#[cfg(target_os = "macos")]
mod native {
    use std::ffi::{c_void, CString};
    use std::sync::mpsc;
    use std::time::Duration;

    use objc2::encode::{Encode, Encoding};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{class, msg_send, sel};
    use serde::Deserialize;
    use serde_json::{json, Value};
    use tauri::{AppHandle, Manager};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point {
        x: f64,
        y: f64,
    }
    unsafe impl Encode for Point {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Size {
        w: f64,
        h: f64,
    }
    unsafe impl Encode for Size {
        const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        origin: Point,
        size: Size,
    }
    unsafe impl Encode for Rect {
        const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
    }

    struct Ptr(*mut AnyObject);
    unsafe impl Send for Ptr {}

    fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
        let (tx, rx) = mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(8)).map_err(|_| "main thread did not answer".to_string())?
    }

    fn ns_window(app: &AppHandle, label: &str) -> Result<Ptr, String> {
        let window = app.get_webview_window(label).ok_or_else(|| format!("no window {label}"))?;
        Ok(Ptr(window.ns_window().map_err(|e| e.to_string())? as *mut AnyObject))
    }

    unsafe fn nsstring(text: &str) -> *mut AnyObject {
        let c = CString::new(text).unwrap_or_default();
        msg_send![class!(NSString), stringWithUTF8String: c.as_ptr()]
    }

    unsafe fn rust_string(ns: *mut AnyObject) -> String {
        if ns.is_null() {
            return String::new();
        }
        let utf8: *const std::ffi::c_char = msg_send![ns, UTF8String];
        if utf8.is_null() {
            String::new()
        } else {
            std::ffi::CStr::from_ptr(utf8).to_string_lossy().to_string()
        }
    }

    unsafe fn class_name(object: *mut AnyObject) -> String {
        if object.is_null() {
            return String::new();
        }
        let cls: *const AnyClass = msg_send![object, class];
        if cls.is_null() {
            String::new()
        } else {
            (*cls).name().to_string_lossy().to_string()
        }
    }

    unsafe fn uptime() -> f64 {
        let info: *mut AnyObject = msg_send![class!(NSProcessInfo), processInfo];
        msg_send![info, systemUptime]
    }

    #[derive(Deserialize)]
    pub struct Mouse {
        /// down | up | drag | move | rdown | rup
        kind: String,
        /// Window points from the top-left of the content (the same numbers the page uses as clientX/clientY).
        x: f64,
        y: f64,
    }

    pub fn mouse(app: &AppHandle, label: &str, m: Mouse) -> Result<Value, String> {
        let window = ns_window(app, label)?;
        on_main(app, move || unsafe {
            let window = window;
            let w = window.0;
            let kind: usize = match m.kind.as_str() {
                "down" => 1,
                "up" => 2,
                "rdown" => 3,
                "rup" => 4,
                "move" => 5,
                "drag" => 6,
                other => return Err(format!("unknown mouse kind {other}")),
            };
            let view: *mut AnyObject = msg_send![w, contentView];
            let bounds: Rect = msg_send![view, frame];
            let location = Point { x: m.x, y: bounds.size.h - m.y };
            let number: isize = msg_send![w, windowNumber];
            let event: *mut AnyObject = msg_send![class!(NSEvent),
                mouseEventWithType: kind,
                location: location,
                modifierFlags: 0usize,
                timestamp: uptime(),
                windowNumber: number,
                context: std::ptr::null_mut::<AnyObject>(),
                eventNumber: 0isize,
                clickCount: 1isize,
                pressure: if kind == 2 || kind == 4 || kind == 5 { 0.0f32 } else { 1.0f32 }];
            if event.is_null() {
                return Err("NSEvent was not created".into());
            }
            // Delivered to the WKWebView itself (its NSResponder methods), not through NSWindow.sendEvent:
            // a window that is not key spends the first click on becoming key, and a test cannot make the app
            // active while someone else is using the Mac. From the web view on, the path is the real one
            // (WebKit hit-testing, real DOM mouse and pointer events).
            let mut views = Vec::new();
            collect_views(view, 0, &mut views);
            let Some(web) = views.into_iter().find(|v| { let n = class_name(*v); n.contains("WebView") && !n.contains("Parent") }) else {
                return Err("no web view in the window".into());
            };
            match kind {
                1 => { let _: () = msg_send![web, mouseDown: event]; }
                2 => { let _: () = msg_send![web, mouseUp: event]; }
                3 => { let _: () = msg_send![web, rightMouseDown: event]; }
                4 => { let _: () = msg_send![web, rightMouseUp: event]; }
                5 => { let _: () = msg_send![web, mouseMoved: event]; }
                _ => { let _: () = msg_send![web, mouseDragged: event]; }
            }
            Ok(json!({"content_h": bounds.size.h, "content_w": bounds.size.w}))
        })
    }

    unsafe fn collect_views(view: *mut AnyObject, depth: usize, out: &mut Vec<*mut AnyObject>) {
        if view.is_null() || depth > 6 {
            return;
        }
        out.push(view);
        let subviews: *mut AnyObject = msg_send![view, subviews];
        let count: usize = msg_send![subviews, count];
        for i in 0..count {
            let child: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            collect_views(child, depth + 1, out);
        }
    }

    #[derive(Deserialize)]
    pub struct Key {
        /// macOS virtual key code (Escape 53, Return 36, Tab 48, Space 49, Up 126, Down 125).
        code: u16,
        #[serde(default)]
        chars: String,
        /// NSEventModifierFlags: shift 1<<17, control 1<<18, option 1<<19, command 1<<20.
        #[serde(default)]
        mods: usize,
    }

    pub fn key(app: &AppHandle, label: &str, k: Key) -> Result<Value, String> {
        let window = ns_window(app, label)?;
        on_main(app, move || unsafe {
            let window = window;
            let w = window.0;
            let number: isize = msg_send![w, windowNumber];
            let is_key: Bool = msg_send![w, isKeyWindow];
            if !is_key.as_bool() {
                let _: () = msg_send![w, makeKeyWindow];
            }
            for kind in [10usize, 11usize] {
                let chars = nsstring(&k.chars);
                let event: *mut AnyObject = msg_send![class!(NSEvent),
                    keyEventWithType: kind,
                    location: Point { x: 0.0, y: 0.0 },
                    modifierFlags: k.mods,
                    timestamp: uptime(),
                    windowNumber: number,
                    context: std::ptr::null_mut::<AnyObject>(),
                    characters: chars,
                    charactersIgnoringModifiers: chars,
                    isARepeat: Bool::NO,
                    keyCode: k.code];
                if event.is_null() {
                    return Err("NSEvent was not created".into());
                }
                let _: () = msg_send![w, sendEvent: event];
            }
            Ok(Value::Null)
        })
    }

    unsafe fn view_tree(view: *mut AnyObject, depth: usize, out: &mut Vec<Value>) {
        if view.is_null() || depth > 8 {
            return;
        }
        let mut entry = json!({"class": class_name(view), "depth": depth});
        let responds: Bool = msg_send![view, respondsToSelector: sel!(title)];
        if responds.as_bool() {
            let title: *mut AnyObject = msg_send![view, title];
            entry["title"] = json!(rust_string(title));
        }
        if class_name(view).contains("VisualEffect") {
            let material: isize = msg_send![view, material];
            let state: isize = msg_send![view, state];
            entry["material"] = json!(material);
            entry["state"] = json!(state);
        }
        out.push(entry);
        let subviews: *mut AnyObject = msg_send![view, subviews];
        let count: usize = msg_send![subviews, count];
        for i in 0..count {
            let child: *mut AnyObject = msg_send![subviews, objectAtIndex: i];
            view_tree(child, depth + 1, out);
        }
    }

    /// NSWindow facts the Tauri API does not give: frame in points, opacity, background alpha, level, views.
    pub fn window_facts(app: &AppHandle, label: &str) -> Result<Value, String> {
        let window = ns_window(app, label)?;
        on_main(app, move || unsafe {
            let window = window;
            let w = window.0;
            let frame: Rect = msg_send![w, frame];
            let opaque: Bool = msg_send![w, isOpaque];
            let shadow: Bool = msg_send![w, hasShadow];
            let key: Bool = msg_send![w, isKeyWindow];
            let visible: Bool = msg_send![w, isVisible];
            let level: isize = msg_send![w, level];
            let color: *mut AnyObject = msg_send![w, backgroundColor];
            let alpha: f64 = if color.is_null() { -1.0 } else { msg_send![color, alphaComponent] };
            let screen: *mut AnyObject = msg_send![w, screen];
            let (screen_frame, visible_frame) = if screen.is_null() {
                (Value::Null, Value::Null)
            } else {
                let f: Rect = msg_send![screen, frame];
                let v: Rect = msg_send![screen, visibleFrame];
                (json!([f.origin.x, f.origin.y, f.size.w, f.size.h]), json!([v.origin.x, v.origin.y, v.size.w, v.size.h]))
            };
            let mut views = Vec::new();
            let content: *mut AnyObject = msg_send![w, contentView];
            view_tree(content, 0, &mut views);
            let app_obj: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let active: Bool = msg_send![app_obj, isActive];
            let policy: isize = msg_send![app_obj, activationPolicy];
            let pressed: usize = msg_send![class!(NSEvent), pressedMouseButtons];
            Ok(json!({
                "frame": [frame.origin.x, frame.origin.y, frame.size.w, frame.size.h],
                "opaque": opaque.as_bool(), "shadow": shadow.as_bool(), "key": key.as_bool(), "visible": visible.as_bool(),
                "level": level, "background_alpha": alpha,
                "screen": screen_frame, "screen_visible": visible_frame,
                "views": views, "app_active": active.as_bool(), "activation_policy": policy, "pressed_mouse_buttons": pressed,
            }))
        })
    }

    /// The status item as AppKit holds it: every view in the status-bar windows, with its title if it has one.
    pub fn tray_views(app: &AppHandle) -> Result<Value, String> {
        on_main(app, move || unsafe {
            let app_obj: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let windows: *mut AnyObject = msg_send![app_obj, windows];
            let count: usize = msg_send![windows, count];
            let mut out = Vec::new();
            for i in 0..count {
                let w: *mut AnyObject = msg_send![windows, objectAtIndex: i];
                if !class_name(w).contains("StatusBar") {
                    continue;
                }
                let frame: Rect = msg_send![w, frame];
                let mut views = Vec::new();
                let content: *mut AnyObject = msg_send![w, contentView];
                view_tree(content, 0, &mut views);
                out.push(json!({"class": class_name(w), "frame": [frame.origin.x, frame.origin.y, frame.size.w, frame.size.h], "views": views}));
            }
            Ok(json!(out))
        })
    }

    /// WKWebView `takeSnapshotWithConfiguration:completionHandler:` written as a PNG. Works over SSH, where
    /// `screencapture` does not; it shows the web content only (not the desktop behind a transparent window).
    pub fn snapshot(app: &AppHandle, label: &str, path: &str) -> Result<Value, String> {
        let window = app.get_webview_window(label).ok_or_else(|| format!("no window {label}"))?;
        let (tx, rx) = mpsc::channel::<Result<Value, String>>();
        let path = path.to_string();
        window
            .with_webview(move |webview| unsafe {
                let wk = webview.inner() as *mut AnyObject;
                let tx = std::sync::Mutex::new(tx);
                let block = block2::RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                    let result = (|| {
                        if image.is_null() {
                            return Err("no snapshot image".to_string());
                        }
                        let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
                        let rep: *mut AnyObject = msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff];
                        if rep.is_null() {
                            return Err("no bitmap".to_string());
                        }
                        let properties: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
                        let png: *mut AnyObject = msg_send![rep, representationUsingType: 4usize, properties: properties];
                        let ok: Bool = msg_send![png, writeToFile: nsstring(&path), atomically: Bool::YES];
                        let wide: isize = msg_send![rep, pixelsWide];
                        let high: isize = msg_send![rep, pixelsHigh];
                        if ok.as_bool() {
                            Ok(json!({"path": path, "px_w": wide, "px_h": high}))
                        } else {
                            Err("could not write the PNG".to_string())
                        }
                    })();
                    if let Ok(tx) = tx.lock() {
                        let _ = tx.send(result);
                    }
                });
                let _: () = msg_send![wk, takeSnapshotWithConfiguration: std::ptr::null_mut::<c_void>() as *mut AnyObject, completionHandler: &*block];
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(8)).map_err(|_| "snapshot timed out".to_string())?
    }
}
