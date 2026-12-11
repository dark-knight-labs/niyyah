# Niyyah Capture (menu-bar app)

A macOS menu-bar app with two parts. Bundle id `bd.burak.niyyah.menubar`, shown as "Niyyah Capture".

- **Quick capture:** press **Option+Command+N**, type, press Enter. The task goes to Niyyah.
- **Focus panel** (ported from [Next Up](https://github.com/alamin-mahamud/nextup)): a task list that opens as a popup under the
  menu-bar icon with a timer per task, deadlines, links, check-in flashes, window-switch reminders,
  dictation and global shortcuts. Every task you add there is also filed in Niyyah.
- **Two-way sync:** a filed task's edits, completion and timer go to Niyyah (queued offline), and what you change in
  Niyyah Web comes back. Niyyah Web's Orbit timer pulse and Sankey "Actual" mix follow the Mac's timer.
- **Stay on track:** a strip at the top of the panel shows the schedule block you are in and the next one
  (`NOW · OT — Deep work · 42m left`), and you can star one task as today's **Small Domino** (pinned first, one click
  to focus on it).

Stack: Tauri 2. `core/` is plain Rust (queue, API client, token store) and is tested on Linux;
`src-tauri/` is the thin shell (tray icon, global shortcut, popover); `ui/` is the web layer
(plain HTML/CSS/JS, no build step, no remote scripts or styles). The focus panel is derived from Next Up
(owner decision 2026-11-28: copy freely, take every feature). Its updater and its release workflow are **not** ported.

## Focus panel: Next Up features and where they live

| Feature | Where |
|---|---|
| Task list: name, done, deadline, link; drag to reorder; edit from the right-click menu | `ui/panel.js`, `ui/panel.html` |
| Per-task timer (`trackedMs`, `startedAt`), awake time only (sleep and display-off excluded) | `ui/tasklogic.js`, `core/src/awake.rs`, `src-tauri/src/awake_clock.rs` |
| Deadlines, highlighted in the last 3 hours | `ui/tasklogic.js` |
| Open a task link (http/https, no credentials, checked in JS and again in Rust) | `core/src/link.rs`, `widget.rs` |
| Check-in flash and shake every N minutes (1 to 60, or off) | `ui/panel.js`, `widget.rs` (`schedule_checkin`) |
| Window-switch reminder: task name flashes over the screen | `focus_switch.rs`, `core/src/focus.rs`, `ui/reminder.*` |
| Browser-tab reminder (Chrome or Safari, via AppleScript) | `focus_switch/browser.rs`; pick the browser in Settings |
| Dictation (speech recognition of the webview) and bulk "one priority per line" | `ui/panel.js` |
| Global shortcuts (previous, next, new task, pause), rebindable | `widget.rs` (`set_task_shortcut`) |
| Tray menu: Capture, Show tasks, Settings, Quit | `main.rs` |
| Settings window: Always on Top, app size (default 100%, Standard), check-in, shake, reminders, shortcuts, Niyyah connection | `ui/panel.html` |
| Local `tasks.json`, atomic writes, mode 0600 | `core/src/taskstore.rs` |
| Offline queue for the Niyyah side | `core/src/queue.rs` (below) |
| Two-way task sync: changes out (`patches.json`), task list in, merge rules | `core/src/sync.rs`, `core/src/capturer.rs`, `ui/tasklogic.js` (`changeFor`, `mergeRemote`), `ui/panel.js` |
| NOW / NEXT schedule strip | `core/src/options.rs` (`schedule`), `ui/tasklogic.js` (`scheduleNow`), `ui/panel.js` (`renderPlan`) |
| Small Domino (one starred task a day) | `ui/tasklogic.js` (`pinDomino`, `moveTask`), `ui/panel.js` (row menu, strip) |
| Software updater | **removed** (no endpoint, no plugin) |

## Focus: one task, one primary window

Focus is part of the task, not a second thing. There is **one entry point, "New Task"**, and one control on
every open task row (the play icon). There is no separate Focus button, screen or tab, and no focus without a task.

- **New Task** (button, or Ctrl+Alt+N): type the task, pick a stream and optional products, and tick **"Focus on this
  task"** to also choose its main window, any extra windows that are fine to use, and a timer (count-up, or a
  countdown of 1 to 240 minutes). **Save** then creates the task, files it in Niyyah and starts the focus on that
  same task, in one step. A quick focus is just a new task with the text you type.
- **Play on a task row** opens a small picker right under the row (main window, allowed windows, timer, **Start
  focus**, or **Timer only** to time the task without watching a window). It is the row's one play/pause control:
  it pauses what runs, resumes a paused focus, and on another row while a focus runs it asks **"Switch focus to
  this task?"**. It never does nothing.
- The focused task's row is highlighted where it is (starting a task never moves it). The **focus banner** is a
  strip of its own between the title bar and the list: state, the clock, **Windows** (opens the window list on
  request), pause/resume and end. The banner's pause button and the row's control are the same control.
- **One clock.** The task's earned time is the only timer: the row, the banner, the collapsed glance and the menu
  bar show the same number. A countdown shows the time left and says "left". Time on a window outside the set is
  not earned; it is shown only as "Away m:ss" while you are away. Pause freezes everything.
- **Reorder** any open task, the running one too: drag the grip, press Alt+Up / Alt+Down on it, or use Move up /
  Move down in the row menu. Done tasks stay below.

Starting a focus starts the task's timer.

Three states, shown the same way in the popup's window list, the task row and the tray icon:

| Front window | Popup window list | Focus banner | Tray icon | Popup shake |
|---|---|---|---|---|
| **Primary** | solid accent fill, "PRIMARY" tag | task name, the clock | calm template icon | no |
| **Allowed** (secondary) | outlined, soft tint, "ALLOWED" tag, "Remove" button | "<task> · allowed window" | subtle blue tint | no |
| **Other** (outside the set) | neutral, muted, "Allow" button | amber "Away · back to Safari", "Away 0:42" | **blinks amber** | **shakes** |
| Primary closed | "CLOSED" tag | amber "<app> window closed" | blinks amber | shakes |

The timer keeps running on the primary and on allowed windows; only an "other" window nudges (after about
1.5 s, so a quick Cmd-Tab and back is not counted). Our own windows (the popup) are neutral. With macOS
**Reduce Motion** on, there is no blink and no shake: the nudge becomes a steady amber icon and the allowed tint
is unchanged. The state table is tested twice (`core/src/focus.rs` `presentation`, `ui/tasklogic.js`
`presentFor`).

Change it mid-session in the popup's window list: click any window to make it the **primary** (the old primary
becomes allowed, so you can go back without a nudge); **Allow** and **Remove** add or drop secondary windows. The
chip pauses and resumes (pause stops the session and the task timer), and **✕ ends** the session. The task earns
tracked time only while you are on the primary or an allowed window and the session is not paused; ending or
pausing stops the task timer, which writes the time to the task.

The primary window and the running session are saved (`focus.json`) and resume after a restart. Every finished
session is appended to `sessions.jsonl` (`task_id`, `client_id`, `task`, `app`, `window`, `allowed_count`,
`mode`, times, `duration_ms`, `away_ms`, `away_count`, `completed`). Both files are owner-only (0600).

**Window names never leave this Mac.** The app and title of the primary and allowed windows exist only in the
running app, `focus.json` and the local part of `sessions.jsonl`. Neither a capture nor a task change has a field for
them: `Capture::to_item` (`core/src/payload.rs`) and `TaskChange::to_wire` (`core/src/sync.rs`) build the server body
from named fields only, and Rust tests feed both a panel object full of window, title, app, bundle id, primary,
allowed, session, away time, lane and the Small Domino pin and check that none of it reaches the wire. The JS side
is pinned the same way (`ui-tests/tasklogic.test.js`, "no window name leaves the Mac"). Focus session records are
never sent at all; `syncable()` strips `app` and `window` from one regardless.

Permissions, least first: the front app and the list of running apps need none. **Window titles need
Accessibility** (AXUIElement); the dialog's "Allow window titles" button triggers the system prompt, and the
first-run note explains it beforehand. Without it, focus works per app. **Screen Recording is never needed.**
Automation is separate and only for the browser-tab reminder.

## Menu bar

The app lives in the menu bar only (no Dock icon). The **menu-bar item is the icon and, while a focus session
runs, the timer** (`12:34`). It never shows a window title or task text. Click the icon: the Next Up style panel
opens as a popup right under it and closes when you click elsewhere or press Esc (unless "Stay open when I click
elsewhere" is ticked). Option+Command+N opens the quick-capture popover instead. The timed check-in also blinks
the icon (8 s) when the popup is closed.

Native vs custom: the tray icon (a monochrome template image, so macOS tints it; blue-tinted and amber variants
are coloured images) and its dropdown (Capture, Show tasks, Settings, Quit) are the **native** macOS menu; Tauri
cannot style them, and Next Up itself uses a native menu. The timer text beside the icon is native too, in the
system font. The popup and every dialog are the custom Next Up design.

## Short screens, scrolling and dropdowns

Nothing is taller than the screen. Rust caps the window to the monitor's work area (menu bar and Dock already out)
minus 24 px, on every resize and again each time the popup opens (`core/src/layout.rs` `fit_height`, tested on
480, 600, 720 and 768 px work areas and at scale 2). Inside the window the content scrolls: the task list, the
New Task and settings dialogs scroll as a whole while the title bar (settings) and the **Save** row (composer)
stay put, and every control is reachable with the wheel, the trackpad and Tab.

Streams, products and windows are compact **dropdowns** in the Next Up style (7 px radius, Inter, Lucide chevron),
not tall lists:

- **Stream**: single select; the last stream you used is preselected; a search box appears above 8 streams.
- **Products (optional)**: multi-select with checkmarks, shown only after a stream is chosen and only if it has
  products; nothing preselected.
- **Main window**: single select. **Also fine to use**: multi-select (the main window is not offered again).
- Each menu has its own max height and scrolls. It opens on the side with more room and is capped to that room
  (measured inside the scrolling dialog, through the CSS zoom), so it never sticks out of the dialog and every
  option stays reachable; it keeps the window from resizing under it. Keyboard: Enter, Space or the arrows open; arrows, Home and End move; Enter or Space
  picks; type to jump; **Esc closes the menu first** (the popup stays open); Tab leaves. Long names get an
  ellipsis and a tooltip.

Checked by `ui-tests/dropdown.test.js` (filter, typeahead, keyboard stepping, summary), `ui-tests/dropdown-fit.test.js`
(real browser: 14 streams and 12 products at app size 80% and 100%, composer and quick popover, the open menu inside
its dialog and every option reachable; needs `playwright-core` and Chrome, else it skips: set `PLAYWRIGHT_CORE` and
`CHROME_PATH`) and `ui-tests/layout-check.js`
(a Playwright function, run through the Playwright MCP: 20 streams and 30 windows at window heights 600, 480 and
300; 51 assertions: dialogs and widget inside the window, Save and New Task visible, content scrolls to its last
child, menus fit and scroll, Tab reaches Save, Esc order). It is not wired into CI.

## Streams and products

The picker lists your Niyyah **streams** (Kahf, Alisha Noor, ...) in a dropdown; long names get an ellipsis and a
tooltip. **Products are optional**: the chosen stream's products show as a
multi-select dropdown with nothing preselected, and a capture works with a stream alone. There is **no lane** in the UI or
in the payload; lanes and products are not linked by default, and Niyyah uses them for its per-stream weekly log
of finished tasks. The last stream you used is preselected.

`GET /api/v1/capture/options` (niyyah `docs/capture-api.md`) lists every non-archived stream with its products
nested: `streams: [{slug, name, color, products: [{slug, name}]}]`. The chip shows `name` (streams have no short
name). The deprecated flat `products` and `day` are ignored; `blocks` (today's schedule rows) is read only for the
NOW / NEXT strip, never to file a capture. Junk gives an empty picker and a message, never a crash. A capture is `{text, stream, products?}`; `client_id` stays in the local queue. The app
always sends `stream`: a task with no stream would not appear in Niyyah's weekly log.

**Server release dependency:** the live server accepts a capture with a stream and no `lane` or `day` only after
the Niyyah release that includes migration `b4d6f8a0c2e5` (an owner-approved release step). **Until that release,
captures against production get a 422**; they are kept in the queue as "refused" with Retry and Dismiss, never
dropped. A 422 is now a real error (an unknown stream is one) and is never retried; the earlier one-time
`lane: "backlog"` retry was removed.

## Look: Next Up replica, with Lucide and Inter

The layout, spacing, states and animations are Next Up's (same HTML and CSS, same window sizes). Deliberate
differences: Lucide icons (one set, stroke 2) instead of text glyphs and CSS shapes; Inter variable (tabular numerals for timers) instead of the system font; added Niyyah rows (stream and
optional product in the composer; connection in Settings; a Focus switch in the composer and a play control on each task row); the pin means "stay open when I click elsewhere" (off by default, it is a menu-bar popup); no software-update section. The
quick-capture popover is the same composer, always open. Assets and licences: `THIRD_PARTY.md`.

### What goes to Niyyah, what stays on your Mac

Sent (only for tasks filed in Niyyah, i.e. with a stream): the task's **name, stream, products, link, exact deadline,
tracked time and running timer**, and later **edits of the name, link and deadline, done / reopened, and every timer
start, pause and stop**. Stays on the Mac: window titles, app names, bundle ids, allowed windows, focus sessions
(`focus.json`, `sessions.jsonl`), away time, the panel order, and the Small Domino pin. A task added without a stream
(Niyyah not set up yet) is never filed and never sent.

## Two-way sync

Each panel task has a client UUID (`id`), sent as `client_id` with its capture (only a real UUID; anything else
would be a 422). The server dedupes on it, and the device routes `GET /api/v1/capture/tasks` and
`PATCH /api/v1/capture/tasks/{client_id}` key on it.

**Out (Mac → Niyyah).** The panel keeps, per filed task, the last state Niyyah was told (`sync`, in `tasks.json`).
Whenever the task differs from it (name, link, deadline, done, timer running or not), the difference is queued as a
change (`queue_task_change`). Tracked time alone never triggers a change (it moves every second); it goes out with
every start, pause, stop and done. A running timer is sent as "banked so far, running since now"
(`tracked_seconds` + `timer_started_at`), so Niyyah's elapsed time (`tracked + now - timer_started_at`) is the
panel's clock, and the web Orbit pulse and Sankey Actual mix show it at once.

Changes wait in `patches.json` (0600), one entry per task: a newer change is merged into the waiting one (newest
value wins, which is what the server's last-write-wins rule needs). A change waits while its task's capture is
still queued (a PATCH before the POST would be a 404); a task ticked before its capture went out is filed born done
(`status: "done"`). Sending follows the capture queue's rules: network, 408, 425,
429 and 5xx back off (5 s doubling to 15 min); 401/403 keep the change and say "the token was refused"; a 422 is
parked as refused and shown under the list with **Dismiss** (a newer change for that task replaces it rather than
merging into it, and the panel resends the task's whole state once, so good values in the refused body are not
lost); a change the shell refuses before queueing (e.g. a name over 300 characters) is shown and retried only when
the task changes again; a 404 (Niyyah has no
such task: never filed, or deleted on the web) drops the change, and the local task keeps every value.

**In (Niyyah → Mac).** The panel reads `GET /capture/tasks?include_done=true&limit=500` at start, when the popup
opens (at most every 15 s), after a wake, every 5 minutes, and after you store a connection. `mergeRemote`
(`ui/tasklogic.js`, tested) applies it:

- a task with a change still on its way (queued here before or after the request, or edited since the pull began)
  is left alone;
- name, link and deadline follow Niyyah; done and tracked time too, **unless the task's timer is running here or it
  holds the focus** (an actively ticking local clock is never clobbered); differences under a second are ignored;
- a task finished on the web moves below the open ones; one reopened there goes to the end of the open tasks;
- Niyyah says a timer runs that is stopped here: this Mac owns the timer, so it sends a stop with its own time;
- an open task this device filed that the panel does not list (a reset `tasks.json`, or a quick capture from the
  ⌥⌘N popover) is added at the end of the open tasks; done ones are not brought back, and a local task is never
  removed because Niyyah does not list it.

A server without the sync routes (404 on the list) is quiet: captures still work and nothing is shown. The merge
waits while you edit a task (inline editor, composer, window picker, a drag).

Known limit: the server's timer runs on wall time, the panel's on awake time (sleep and display-off excluded) and
only on the focus windows. While the Mac sleeps or you are away from a focus, Niyyah's live estimate runs ahead;
the next pause, stop or done sends the panel's exact time and corrects it.

## Stay on track: schedule strip and Small Domino

**NOW / NEXT strip.** From `/capture/options` `blocks` (today's weekday or weekend schedule) and the clock: the
block you are in with the minutes left, and the next block starting within 12 hours, e.g.
`NOW · OT — Deep work · 42m left` / `NEXT · DW — Admin · in 42m`. Slots are `HH:MM`; a block that ends before it
starts runs past midnight; a slot named after a prayer (`fajr`) cannot be placed on the clock and is skipped. No
matching block: the line hides; no schedule at all: the strip hides. It refreshes every minute, the schedule every
15 minutes and after a wake (the last good copy is kept offline). It is one or two short single-line rows (ellipsis,
never wrapping), shown in the glance and the expanded panel, and the list below still scrolls on short screens.

**Small Domino (★).** Right-click a task (or Shift+F10), **★ Make today's Small Domino**: it moves to the top with a
star, the glance shows it when nothing is timed, and the strip offers **Start focus**: one click starts a focus on
the main window you used last (or opens the window picker the first time; with a focus on another task it asks to
switch). It stays first: it cannot be dragged and nothing is placed above it. The star is for one day (it is kept as
the date in `tasks.json`) and only one task has it; choosing it again takes it off. It is **local only**: Niyyah's
own "small domino" is a per-stream weekly marker on pipeline items, and device captures are day tasks, so there is
nothing on the server to map it to without an API change, and none is made.

## How a capture travels

1. The popover has a text field, the **stream** column (last used preselected), optional **product** chips and
   Save. Enter saves, Escape closes. No lane.
2. Save writes the capture to a queue file in the app data folder (mode 0600) and returns at once.
3. A background sender posts it (with the task's extras, see "Two-way sync"). The server's 201 is the only thing
   that removes it from the queue.
   Network errors, 429 and 5xx back off 5 s, 10 s, 20 s ... up to 15 min. A 401/403 keeps the capture
   and asks you to check the token. Any other 4xx (the server will never accept it) parks the capture
   as "refused" in the popover list, with Retry and Dismiss. Nothing is dropped silently.
4. The queue is at-least-once, but the capture carries its `client_id`, so if the server stored it and the reply
   was lost, the retry is recognised and answered with the first task (HTTP 200), not a second one.

## API contract (what the app calls)

Auth for all four: `Authorization: Bearer nyd_...` (a device token, created and revoked in Niyyah under
**Settings > Devices**). Full contract: niyyah `docs/capture-api.md`.

`POST /api/v1/vault/items` (a device-token task on today, under the stream):

```json
{"text": "Call the bank", "stream": "kahf", "products": ["dns"], "client_id": "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11",
 "link": "https://example.com/a", "deadline_at": "2026-12-01T17:30:00Z", "timer_started_at": "2026-11-28T09:00:00Z"}
```

`products`, `link`, `deadline_at`, `tracked_seconds` (omitted when 0) and `timer_started_at` (only while the timer
runs) are left out when empty. `day` and `lane` are never sent. Instants are ISO 8601 UTC, whole seconds.

`PATCH /api/v1/capture/tasks/{client_id}`: only the fields that changed, e.g.
`{"done": true, "tracked_seconds": 1800, "timer_started_at": null}`. `null` clears `link`, `deadline_at` and
`timer_started_at`.

`GET /api/v1/capture/tasks?include_done=true&limit=500`: this device's tasks, read at most 4 MiB.

`GET /api/v1/capture/options` (read-only):

```json
{"streams": [{"slug": "kahf", "name": "Kahf", "color": "violet", "products": []},
             {"slug": "alisha", "name": "Alisha Noor", "color": "rose", "products": [{"slug": "cart", "name": "Cart"}]}],
 "blocks": [{"block": "OT", "start": "06:00", "end": "10:00", "what": "Deep work", "stream": "kahf"}]}
```

The reply is cached for the session and the last good copy is kept on disk, so a capture can still be filed
while offline.

## Security rules (each has a test in `core/tests`)

- The server URL must be `https`. `http` is accepted only for `localhost`, `127.0.0.1` and `::1` (tests).
  URLs with credentials, a query or a fragment are refused. Redirects are never followed.
- The token is stored only in the macOS Keychain (service `bd.burak.niyyah.menubar`). It is never written to
  a file or a log line, and is sent only to the configured server. Only `nyd_` device tokens are accepted;
  an export token (`nyt_`) is refused when pasted. The paste field is cleared once the token is stored.
- Capture text is not logged either.
- The webview never reaches the network: its CSP is `default-src 'none'; script-src 'self'; style-src 'self';
  img-src 'self'; connect-src ipc:` (no `unsafe-inline`, no remote host). The Rust core makes every request.
- Tauri command ACL: Tauri 2.12 enforces capabilities on app commands only when the build has an app manifest
  (`webview/mod.rs`: the check runs for app commands only if a manifest exists; without one every local window may
  call every command). `build.rs` therefore registers all commands, and `capabilities/` gives the popover, the
  panel and the reminder overlay exactly the commands their page calls, plus `core:default`; no file, shell, http
  or opener access. `core/tests/acl.rs` checks that the manifest, the handler list, the capability files and the
  `invoke` calls in the page scripts agree in both directions.
- Changing the server to a different host (scheme, host or port) is **refused** unless you also paste a new device
  token: the old token belongs to the old host and is never sent to a new one, and queued capture text never goes
  there either. Settings validate the token first and save nothing if it is bad.
- The only text beside the tray icon is a timer (`^[0-9:]{0,8}$`, enforced in Rust); anything else is dropped.
- Local files (`tasks.json`, `focus.json`, `sessions.jsonl`, the capture queue, `patches.json`) are written 0600; the
  session log rotates at about 1 MiB; the options reply is read at most 1 MiB, the task list at most 4 MiB.
- A task id is checked to be a UUID before it is queued or put in a PATCH path (no path tricks such as `../`).
  Links in captures and changes are checked (http/https, host, no credentials, at most 2048) before they are queued.
- The sync commands (`queue_task_change`, `pull_tasks`, `sync_state`, `discard_change`) are allowed for the panel
  window only (`capabilities/panel.json`, checked by `core/tests/acl.rs`).

## Known risks

- Accessibility (AX) calls for window titles can block when an app is hung. They run off the UI thread (the window
  list is an async command, the watcher looks at the screen with its lock released), but a very slow app can still
  delay a nudge by a poll.
- Nothing here has been seen on a real macOS screen from this build (see "What is verified").

## Develop and test (Linux or Mac)

```sh
cd apps/menubar/core
cargo test                    # queue, retry, offline-then-online, payload, https rule, secrets, CSP,
                              # task store, link rule, awake clock, focus rules, two-way sync (tests/sync.rs)
cargo clippy --all-targets -- -D warnings
cargo test -- --ignored       # the end-to-end test (see below)
cd ..
node --test ui-tests/*.test.js   # app size default + migration, dropdown fit (browser, skips without playwright-core), timer math, deadlines, link check, reorder, shortcut cycling, payload mapping, sync merge, schedule strip, Small Domino
```

`src-tauri` (the shell) needs a webview and only builds on the Mac: `cd src-tauri && cargo clippy -- -D warnings`.

End-to-end against the real API (device-token API is merged, PR #114):

```sh
NIYYAH_E2E_URL=https://<niyyah-api-host> NIYYAH_E2E_TOKEN=nyd_... cargo test -- --ignored
```

It creates one task named "menubar e2e capture (delete me)". Delete it afterwards.

### On the real Mac: `e2e/run-mac.sh`

From the jump host, `e2e/run-mac.sh` syncs this folder to the Mac (`ssh macbook-air`), builds a **test build**
(cargo feature `e2e`: its own bundle id `bd.burak.niyyah.menubar.e2e`, its own data folder, an in-memory token, no
global shortcuts, a control server on 127.0.0.1) and runs `e2e/mac/runner.py` there. The installed app and its data
are never touched. Tests drive the real WKWebView with native mouse and key events, read the real window, tray and
files, and use a fake Niyyah API on localhost. `e2e/run-mac.sh fast [id-prefix ...]` to iterate, `all` for the
release-profile build, the `.dmg` and every test, `test pkg.` for the packaging checks, `test soak.` for the
30-minute soak. The fake API serves the sync routes too (`sync.` tests). Every mode checks first that the Mac answers
(5 s) and exits 3 if it does not, so nothing hangs while it is off the LAN/VPN.

### Install the new build on the Mac: `e2e/run-mac.sh install`

One command from the jump host: sync, release build (`cargo tauri build --target aarch64-apple-darwin --bundles
app,dmg`, a failed build stops here), ad-hoc signature verified (`codesign --verify --deep --strict`; re-signed
ad hoc with its entitlements kept only if it does not verify), the bundle id checked, a staged copy in
`/Applications` verified, then the running Niyyah Capture is asked to quit (TERM after 10 s; if it still runs, the
install stops with nothing changed), the old bundle is moved aside and the new one in, `lsregister -f`, `open -a`,
and the old bundle is deleted only once the new app is seen running a few seconds later; otherwise the old bundle
is put back and relaunched. A half-made staged copy is always removed. It changes only `/Applications/Niyyah Capture.app`: the Keychain token and the app data folder are
never touched, so tasks, queues and settings carry over. The first launch of a new ad-hoc build may need the
Gatekeeper steps below once. Results (summary, one evidence file per test, pictures) land in `e2e/results/<run>/` (not committed).
The Mac must be open, unlocked and awake; the popup goes back to its glance when it loses key focus, so someone
working on the Mac at the same time can make single tests fail.

## Build on your Mac (Apple Silicon, unsigned)

```sh
scripts/build-macos.sh
```

It checks for Xcode command line tools and rustup, updates stable Rust (Tauri 2 needs 1.90 or newer), adds the
`aarch64-apple-darwin` target, installs the Tauri CLI if missing, runs the core tests, builds, and prints the
paths of the `.app` and the `.dmg`. The bundle is ad-hoc signed only: there is no Developer ID and no
notarisation, so macOS will not open it silently the first time.

## First run on your Mac (Gatekeeper)

1. Open the `.dmg`, drag **Niyyah Capture** to Applications.
2. In Applications, **right-click (or Control-click) Niyyah Capture, choose Open**, then **Open** in the dialog.
3. If there is no Open button in that dialog (macOS 15 Sequoia and later removed the shortcut): try to open the
   app once, then go to **System Settings > Privacy & Security**, scroll to the message about "Niyyah Capture"
   and click **Open Anyway**, then confirm with your password.
4. Last resort: `xattr -dr com.apple.quarantine "/Applications/Niyyah Capture.app"`.
5. The app has no Dock icon. Click the small ring in the menu bar to open the panel under it, or press **Option+Command+N** for quick capture. The first time, a short note explains each permission before macOS asks for it.
6. Create a device token in Niyyah: **Settings > Devices**, copy it (it is shown once). In the app, open the tray
   menu, **Settings…**, and under "Niyyah connection" paste your Niyyah address and the token. Press Store.
   (The quick-capture popover has the same fields under its own Settings link.) macOS may ask to let the app
   use the Keychain: allow it.
7. Permissions, asked when each feature is first used: **Automation** (browser-tab reminders, Chrome or Safari),
   **Microphone** and **Speech Recognition** (dictation). Window-switch reminders and global shortcuts need no
   permission on current macOS; if a shortcut does nothing, add the app under **Privacy & Security >
   Accessibility** or **Input Monitoring**.
8. First capture: press **Option+Command+N**, type a task, pick a stream (and, if you like, a product), press **Save**. It appears in
   Niyyah within a few seconds. A refused-token message means the token was revoked or mistyped: create a new one.

Revoke a lost laptop's access in Niyyah under **Settings > Devices > Revoke**; the app then keeps your captures and
shows that the token was refused.

## What is verified

On the Linux jump host: everything in `core/` (unit tests, flow tests, the sync tests, the secrets test, the CSP and
ACL tests) against a scripted local HTTP server, `cargo clippy --all-targets -D warnings`, the pure panel logic in
`ui-tests/`, and the panel itself in headless Chromium (`dropdown-fit`, and the sync, strip and Small Domino flow with
a stubbed bridge). The two-way sync, the strip, the Small Domino and `run-mac.sh install` have **not been run on the
Mac yet** (it was off the network when they were written): run `e2e/run-mac.sh cheap`, `fast sync.` and `install`
once it is back. On the Mac (Apple Silicon, macOS 26.5): `cargo clippy -D warnings` on `core` and `src-tauri`, the core tests, the
release build, an ad-hoc signed `.app`/`.dmg`, and a launch that stays up and runs its queue flush without a token.
The real-Mac suite (`e2e/run-mac.sh`, above) covers the timer and its one clock, pause and resume, reorder by
drag and keys, the focus states with scripted and real windows, the pickers, capture and its queue, settings and
the token, the tray title and icon states, every layout mode and the release packaging.
Not verified (needs a person at the screen, a token, or both): the Keychain store, tray template
rendering by eye, the global shortcuts as real key presses, window titles through a real Accessibility grant, dictation and its permission prompts,
Automation prompts for the browser-tab reminder, window-switch reminders, and the CSP inside the real webview
(a blocked script would show as a dead panel). The end-to-end test against the real API needs a real token.
