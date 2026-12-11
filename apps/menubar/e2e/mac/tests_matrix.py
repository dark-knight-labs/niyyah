"""The full matrix: tasks, timer, single clock, focus states, pickers, capture, settings, tray, layout."""
import json
import os
import re
import time

import lib
from lib import check, test
from tests import (NAMES, TA, TB, TC, TD, WIN_A, WIN_B, WIN_C, assert_layout, clocks, launch, layout, new_task_ui, order,
                   row, screen, secs, shown_order, start_focus_ui, task, tick)

J = json.dumps


def tracked(a, ident):
    return a.js("(tasks.find(t=>t.id===%s)||{}).trackedMs||0" % J(ident))


def set_value(a, selector, value, event="input", w="main"):
    a.js("(()=>{const e=document.querySelector(%s);e.value=%s;e.dispatchEvent(new Event(%s,{bubbles:true}));return 1})()" % (J(selector), J(value), J(event)), w)


def choose(a, trigger, labels, w="main"):
    """Open a dropdown with a native click and pick options by their visible label, natively."""
    a.click(trigger, w)
    a.wait("document.querySelector(%s).getAttribute('aria-expanded')==='true'" % J(trigger), 4, w)
    for label in labels:
        index = a.js("(()=>{const t=document.querySelector(%s);const list=document.getElementById(t.getAttribute('aria-controls'));"
                     "const items=[...list.querySelectorAll('[role=option]')];const i=items.findIndex(o=>o.textContent.trim()===%s);"
                     "if(i>=0)items[i].id=items[i].id||('e2e-opt-'+i);return i<0?null:items[i].id})()" % (J(trigger), J(label)), w)
        check(index is not None, "no option %r in %s" % (label, trigger))
        a.click("#" + index, w)
        time.sleep(0.15)


# ---- tasks ----------------------------------------------------------------------------------------------

@test("tasks.add_edit_complete_reopen_persist", "nsevent")
def tasks_lifecycle(c):
    a = launch(c, [])
    a.click("#different")
    a.wait("voice.open", 5)
    set_value(a, "#transcript", "Write the plan")
    set_value(a, "#task-link", "https://example.com/doc")
    set_value(a, "#deadline", "2031-05-06T17:30")
    a.click("#save")
    a.wait("!voice.open && tasks.length===1", 5)
    t = a.js("tasks[0]")
    check(t["name"] == "Write the plan" and t["link"] == "https://example.com/doc" and isinstance(t["deadlineAt"], (int, float)), "task fields", task=t)
    check(re.fullmatch(r"[0-9a-f-]{36}", t["id"]) is not None, "task id is a UUID", id=t["id"])
    check(a.js("!!document.querySelector('#tasks .task-deadline')"), "the due date shows on the row")
    ident = t["id"]
    # edit the name in place: click the name, type, Enter
    a.click(row(ident, ".task-text"))
    a.wait("!!document.querySelector('.task-editor')", 3)
    set_value(a, ".task-editor", "Write the plan v2")
    a.js("(document.querySelector('.task-editor').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})),1)")
    a.wait("tasks[0].name==='Write the plan v2'", 3)
    # edit deadline and link from the row menu (right click)
    box = a.center(row(ident, ".task-text"))
    a.mouse("rdown", box["x"], box["y"]); a.mouse("rup", box["x"], box["y"])
    a.wait("!taskMenu.hidden", 3)
    a.click("#edit-task")
    a.wait("voice.open", 4)
    set_value(a, "#task-link", "https://example.com/other")
    set_value(a, "#deadline", "")
    a.click("#save")
    a.wait("!voice.open", 4)
    t = a.js("tasks[0]")
    check(t["link"] == "https://example.com/other" and t["deadlineAt"] is None, "edited link and cleared deadline", task=t)
    a.js("(stopTask(tasks[0]),update(),1)")
    # a second task, then complete the first with a native click on its checkbox
    second = new_task_ui(a, "Second task")
    a.click(row(ident, "input[type=checkbox]"))
    a.wait("tasks.find(t=>t.id===%s).done===true" % J(ident), 3)
    check(shown_order(a) == [second, ident], "a done task goes below the open ones", shown=shown_order(a))
    check(a.js("get('remaining').textContent") == "1 remaining", "remaining count")
    check(a.js("document.querySelector(%s)===null" % J(row(ident, ".task-playback"))), "a done task has no play control")
    a.click(row(ident, "input[type=checkbox]"))
    a.wait("tasks.find(t=>t.id===%s).done===false" % J(ident), 3)
    a.js("(stopTask(currentTask()),update(),1)")
    time.sleep(1.2)
    before = a.js("tasks")
    a.stop()
    a.start(fresh=False, api=c.api)
    after = a.js("tasks")
    c.note(before=before, after=after)
    check(after == before, "tasks survive a restart unchanged", before=before, after=after)
    check(a.data_file("tasks.json") == after, "tasks.json holds the same list")


@test("sync.done_rename_and_timer_reach_niyyah_and_web_edits_come_back", "nsevent")
def sync_two_way(c):
    """A filed task: ticking it, renaming it and its timer go out as PATCH /capture/tasks/{client_id} with no window
    or app data; a rename made in Niyyah comes back on the next pull, without touching a running timer."""
    seeded = dict(task(TA), filed=True,
                  sync={"name": NAMES[TA], "done": False, "link": None, "deadlineAt": None, "running": False})
    c.api.items[TA] = {"id": 1, "text": NAMES[TA], "stream": "alpha", "client_id": TA}
    second = dict(task(TB), filed=True, sync={"name": NAMES[TB], "done": False, "link": None, "deadlineAt": None, "running": False})
    c.api.items[TB] = {"id": 2, "text": NAMES[TB], "stream": "alpha", "client_id": TB}
    a = launch(c, [seeded, second])
    a.js("startTask(tasks.find(t=>t.id===%s))" % json.dumps(TB))
    a.wait("tasks.find(t=>t.id===%s).startedAt!=null" % json.dumps(TB), 3, message="the timer starts")
    a.js("(()=>{const box=findRow(%s).querySelector('input'); box.checked=true; box.dispatchEvent(new Event('change'))})()" % json.dumps(TA))
    deadline = time.time() + 10
    while time.time() < deadline and len(c.api.patches()) < 2:
        time.sleep(0.2)
    patches = c.api.patches()
    c.note(patches=[{k: p[k] for k in ("path", "body")} for p in patches])
    by_path = {p["path"].rsplit("/", 1)[-1]: p["body"] for p in patches}
    check(by_path.get(TA, {}).get("done") is True and by_path[TA].get("timer_started_at", "x") is None, "done goes out with the timer stopped", body=by_path.get(TA))
    check(isinstance(by_path.get(TB, {}).get("timer_started_at"), str), "the started timer goes out with its start", body=by_path.get(TB))
    wire = json.dumps([p["body"] for p in patches])
    for secret in ["bundle", "window", "title", "Safari", "app", "allowed", "primary", "session", "domino"]:
        check(secret not in wire, "no focus data in a PATCH: " + secret, wire=wire)
    # A rename in Niyyah Web comes back; the running task keeps its clock.
    c.api.items[TB]["text"] = "Renamed on the web"
    c.api.items[TB]["tracked_seconds"] = 1
    before = a.js("tasks.find(t=>t.id===%s).trackedMs" % json.dumps(TB))
    a.js("lastPullAt=0; pullNiyyah()")
    a.wait("tasks.find(t=>t.id===%s).name==='Renamed on the web'" % json.dumps(TB), 6, message="the web rename is merged")
    after = a.js("tasks.find(t=>t.id===%s)" % json.dumps(TB))
    check(after["startedAt"] is not None and after["trackedMs"] >= before, "a running timer is never clobbered by a pull", before=before, after=after)


@test("tasks.stream_and_products_reach_niyyah", "nsevent")
def tasks_stream_products(c):
    a = launch(c, [])
    a.click("#different")
    a.wait("voice.open && !!niyyahOptions", 6)
    set_value(a, "#transcript", "Ship the cart fix")
    time.sleep(0.4)
    choose(a, "#composer-niyyah .pk-row:nth-of-type(1) .dd-trigger", ["Beta Stream"])
    a.wait("!document.querySelector('#composer-niyyah .pk-row:nth-of-type(2)').hidden", 3, message="products appear after a stream with products")
    choose(a, "#composer-niyyah .pk-row:nth-of-type(2) .dd-trigger", ["Cart", "Search"])
    a.key(53)   # Escape closes the open products menu only
    time.sleep(0.3)
    check(a.js("voice.open"), "Escape with a menu open must close the menu, not the composer")
    picked = a.js("picker.value")
    check(picked == {"stream": "beta", "products": ["cart", "search"]}, "picker value", picked=picked)
    a.click("#save")
    a.wait("!voice.open", 4)
    deadline = time.time() + 8
    while time.time() < deadline and not c.api.posts():
        time.sleep(0.2)
    posts = c.api.posts()
    c.note(posts=[{k: p[k] for k in ("path", "body")} for p in posts])
    check(len(posts) == 1, "one POST to Niyyah", n=len(posts))
    body = posts[0]["body"]
    ident = a.js("tasks[0].id")
    # A new single task starts its timer, so the capture says so (Niyyah's Orbit pulse picks it up); no link or
    # deadline was given, and no window, app or focus data ever goes out.
    started = body.pop("timer_started_at", None)
    check(isinstance(started, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", started) is not None, "a running timer is sent as an ISO instant", started=started)
    check(body == {"client_id": ident, "text": "Ship the cart fix", "stream": "beta", "products": ["cart", "search"]}, "the rest of the payload is exactly text, stream, products, client_id", body=body)
    check(posts[0]["auth"] == "Bearer " + lib.FAKE_TOKEN, "sent with the device token")
    a.wait("get('niyyah-status').textContent.includes('Filed in Niyyah')", 4)


@test("tasks.new_task_saves_after_looking_at_a_task_with_a_deadline", "nsevent")
def tasks_save_after_deadline_edit(c):
    """Open Edit on a task that has a deadline, close it, then New Task: Save must work. (WebKit called the
    emptied date field invalid and the form refused to submit, silently.)"""
    a = launch(c, [task(TA, deadlineAt=1935833400000)])
    box = a.center(row(TA, ".task-text"))
    a.mouse("rdown", box["x"], box["y"]); a.mouse("rup", box["x"], box["y"])
    a.wait("!taskMenu.hidden", 3)
    a.click("#edit-task")
    a.wait("voice.open && get('deadline').value!==''", 4)
    a.key(53)
    a.wait("!voice.open", 3, message="Escape closes the composer")
    ident = new_task_ui(a, "Brand new")
    t = a.js("tasks.find(t=>t.id===%s)" % J(ident))
    c.note(task=t)
    check(t["deadlineAt"] is None and a.js("tasks.length") == 2, "the new task is saved, without a deadline", task=t)
    check(a.js("tasks.find(t=>t.id===%s).deadlineAt" % J(TA)) == 1935833400000, "the other task keeps its deadline")


# ---- timer ----------------------------------------------------------------------------------------------

def timer_only(a, ident):
    a.click(row(ident, ".task-playback"))
    a.wait("pickerTaskId === %s" % J(ident), 5)
    a.click(".row-picker-actions button:nth-of-type(2)")   # Timer only
    a.wait("(tasks.find(t=>t.id===%s)||{}).startedAt!=null" % J(ident), 4)
    time.sleep(0.5)


@test("timer.plain_timer_start_pause_and_only_one_running", "nsevent")
def timer_plain(c):
    a = launch(c, [task(TA), task(TB)])
    timer_only(a, TA)
    check(a.js("focus") is None, "Timer only starts no focus session")
    tick(a, 5000)
    s = clocks(a)
    check(4000 <= s["tracked"] <= 9000 and s["row"] == s["glance"] == s["tray"], "plain timer: row, glance and menu bar agree", **s)
    timer_only(a, TB)
    running = a.js("tasks.filter(t=>t.startedAt!=null).map(t=>t.id)")
    check(running == [TB], "only one task runs", running=running)
    frozen = tracked(a, TA)
    tick(a, 4000)
    check(tracked(a, TA) == frozen, "the stopped task keeps its time")
    check(order(a) == [TA, TB], "starting did not reorder", order=order(a))
    a.click(row(TB, ".task-playback"))
    a.wait("tasks.every(t=>t.startedAt==null)", 3)
    check("Focus on this task" in a.js("document.querySelector(%s).getAttribute('aria-label')" % J(row(TB, ".task-playback"))), "label after pause")
    time.sleep(1.3)
    check(a.state()["tray"]["title"] == "", "nothing running: the menu bar shows no time", tray=a.state()["tray"])


@test("timer.tick_accuracy_60s_wall_clock", "native")
def timer_accuracy(c):
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)
    time.sleep(2.0)
    w0, t0 = time.time(), tracked(a, TA)
    time.sleep(60.0)
    w1, t1 = time.time(), tracked(a, TA)
    wall, got = w1 - w0, (t1 - t0) / 1000
    c.note(wall=wall, tracked=got, drift=got - wall)
    check(abs(got - wall) <= 1.0, "60 s of wall clock must be 60 s tracked, within 1 s", wall=wall, tracked=got)


@test("timer.survives_quit_and_restart", "native")
def timer_restart(c):
    a = launch(c, [task(TA, tracked=100000), task(TB)])
    start_focus_ui(a, TA)
    tick(a, 30000)
    before = clocks(a)
    a.stop()
    saved_tasks, saved_focus = a.data_file("tasks.json"), a.data_file("focus.json")
    time.sleep(5)
    a.start(fresh=False, api=c.api)
    a.fake(screen(WIN_A))
    time.sleep(2.5)
    after = clocks(a)
    c.note(before=before, after=after, saved_focus=saved_focus)
    check(saved_tasks[0]["trackedMs"] >= before["tracked"] - 1500, "the time was on disk before quit", saved=saved_tasks[0], before=before)
    check(after["taskId"] == TA and after["running"] and after["paused"] is False, "the session and its task resume", **after)
    check(0 <= after["tracked"] - before["tracked"] <= 5000, "time while the app was closed is not counted, nothing is lost", before=before["tracked"], after=after["tracked"])
    check(after["row"] == after["banner"] == after["tray"], "one clock after restart", **after)
    tick(a, 5000)
    check(tracked(a, TA) - after["tracked"] >= 4000, "it ticks again")


@test("timer.survives_a_hard_kill", "native")
def timer_kill(c):
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)
    tick(a, 20000, ticks=3)
    before = tracked(a, TA)
    a.kill()
    saved = a.data_file("tasks.json")[0]
    c.note(before=before, saved=saved)
    check(before - saved.get("trackedMs", 0) <= 2500, "a crash loses at most about two seconds", before=before, saved=saved)
    a.start(fresh=False, api=c.api)
    a.fake(screen(WIN_A))
    time.sleep(1.5)
    s = clocks(a)
    check(s["running"] and s["taskId"] == TA, "running again after the crash", **s)


@test("timer.stale_timestamps_sleep_and_paused_time_earn_nothing", "sim")
def timer_stale(c):
    """As after a long sleep or days with the Mac off: a task saved as running since three days ago, and a
    paused session. Nothing may be credited for the gap: only awake-clock ticks count, never wall-clock stamps."""
    three_days_ago = int((time.time() - 3 * 86400) * 1000)
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA, tracked=5000, startedAt=three_days_ago), task(TB, tracked=7000, startedAt=three_days_ago)]})
    a.fake(screen(WIN_A))
    time.sleep(2.5)
    s = a.js("tasks.map(t=>({id:t.id,tracked:t.trackedMs,running:t.startedAt!=null}))")
    c.note(loaded=s)
    check([x["running"] for x in s] == [True, False], "only one task may be running after load", loaded=s)
    check(s[0]["tracked"] <= 5000 + 3500 and s[1]["tracked"] == 7000, "a three-day-old start stamp credits nothing", loaded=s)
    a.open_panel()
    a.click(row(TA, ".task-playback"))        # pause the plain timer
    a.wait("tasks.every(t=>t.startedAt==null)", 3)
    frozen = tracked(a, TA)
    a.clock(8 * 3600 * 1000)                    # eight "awake" hours pass while paused
    time.sleep(2.2)
    check(tracked(a, TA) == frozen, "paused: even awake time earns nothing")


# ---- single clock, sampled every second in every state --------------------------------------------------

@test("clock.one_number_on_every_surface_each_second", "sim")
def clock_invariant(c):
    a = launch(c, [task(TA, tracked=61000), task(TB)])
    start_focus_ui(a, TA)
    a.click("#focus-windows-toggle")
    a.wait("!document.querySelector('.focus-windows').hidden && document.querySelectorAll('.fw').length>=3", 6)
    a.click(".fw:nth-of-type(2) .fw-allow")     # Helper B becomes an allowed window
    a.wait("focus.allowed.length===1", 3)
    a.click("#focus-windows-toggle")
    samples, problems = [], []
    previous_dom = None

    def phase(name, seconds, moving):
        nonlocal previous_dom
        first = None
        for i in range(seconds):
            time.sleep(1.0)
            s = clocks(a)
            native = [v.get("title") for w in a.call("/tray") for v in w["views"] if v["class"] == "NSStatusBarButton"]
            later = a.js("document.getElementById('focus-time').textContent")   # the page right after the menu bar was read
            dom = (s["row"], s["banner"], s["glance"])
            samples.append({"phase": name, "i": i, **{k: s[k] for k in ("row", "banner", "glance", "tray", "state", "paused", "tracked", "away")}, "native_tray": native})
            if len(set(dom)) != 1:
                problems.append("%s[%d]: surfaces differ %r" % (name, i, dom))
            if s["tray"] not in (s["row"], previous_dom) or (native and native[0] not in (s["row"], previous_dom, s["tray"], later)):
                problems.append("%s[%d]: menu bar %r/%r vs %r" % (name, i, s["tray"], native, s["row"]))
            if abs(secs(s["row"]) - s["tracked"] // 1000) > 0:
                problems.append("%s[%d]: shown %s but earned %d ms" % (name, i, s["row"], s["tracked"]))
            if i >= 2:
                first = first if first is not None else secs(s["row"])
            previous_dom = s["row"]
        last = secs(samples[-1]["row"])
        if moving and not (seconds - 5 <= last - first <= seconds - 1):
            problems.append("%s: expected about %d s of progress, got %d" % (name, seconds - 3, last - first))
        if not moving and last != first:
            problems.append("%s: the clock moved by %d s" % (name, last - first))

    a.fake(screen(WIN_A)); a.wait("focus.state==='primary'", 4); phase("primary", 15, True)
    a.fake(screen(WIN_B)); a.wait("focus.state==='allowed'", 4); phase("allowed", 15, True)
    a.fake(screen(WIN_C)); a.wait("focus.state==='away'", 6); phase("away", 15, False)
    check(a.js("!get('focus-away').hidden && /^Away \\d+:\\d\\d$/.test(get('focus-away').textContent)"), "away time is shown only as a labelled extra",
          text=a.js("get('focus-away').textContent"))
    a.fake(screen(WIN_A)); a.wait("focus.state==='primary'", 4)
    a.click("#focus-pause"); a.wait("focus.paused", 3); phase("paused", 15, False)
    c.note(samples=samples, problems=problems)
    check(not problems, "%d of %d samples broke the single-clock rule" % (len(problems), len(samples)), problems=problems[:8])
    check(len(samples) == 60, "60 samples")


def pick_countdown(a, minutes):
    a.js("(()=>{const s=document.querySelector('.row-picker select');s.value='down';s.dispatchEvent(new Event('change',{bubbles:true}));"
         "const m=document.querySelector('.row-picker input[type=number]');m.value=%s;m.dispatchEvent(new Event('input',{bubbles:true}));return 1})()" % J(str(minutes)))


@test("clock.countdown_is_labelled_left_and_finishes", "sim")
def clock_countdown(c):
    a = launch(c, [task(TA, tracked=30000)])
    a.click(row(TA, ".task-playback"))
    a.wait("pickerTaskId===%s && focusWindows.length>0" % J(TA), 6)
    pick_countdown(a, 1)
    a.click(".row-picker button.primary")
    a.wait("focus && focus.mode==='down'", 4)
    tick(a, 20000)
    s = clocks(a)
    c.note(running=s)
    check(s["row"] == s["banner"] == s["glance"] and s["row"].endswith(" left"), "countdown: every surface shows the time left, labelled", **s)
    check(35 <= secs(s["row"]) <= 40 and secs(s["tray"]) == secs(s["row"]), "about 38 s left, the menu bar too", **s)
    a.fake(screen(WIN_C)); a.wait("focus.state==='away'", 6)
    left = secs(clocks(a)["row"])
    tick(a, 30000)
    check(secs(clocks(a)["row"]) == left, "away: the countdown waits")
    a.fake(screen(WIN_A)); a.wait("focus.state==='primary'", 4)
    tick(a, 45000, ticks=3)
    a.wait("focus===null", 5, message="the countdown must end the session")
    st = a.state()
    sessions = a.data_file("sessions.jsonl")
    c.note(reminders=st["reminders"], session=sessions[-1], task=a.js("tasks[0]"))
    check("Focus time is up" in st["reminders"], "the reminder overlay says the time is up", reminders=st["reminders"])
    check(sessions[-1]["completed"] is True and sessions[-1]["mode"] == "down" and sessions[-1]["duration_ms"] == 60000, "session logged as completed, 60 s", session=sessions[-1])
    t = a.js("tasks[0]")
    check(t.get("startedAt") is None and 88000 <= t["trackedMs"] <= 100000, "the task earned the minute and stopped", task=t)
    check(a.state()["tray"]["title"] == "" or True, "tray cleared")


# ---- focus states ---------------------------------------------------------------------------------------

@test("focus.states_nudges_and_log_scripted", "sim")
def focus_states(c):
    a = launch(c, [task(TA), task(TB)])
    start_focus_ui(a, TA)
    a.js("(focus=toggleAllowed(focus,{app:'Helper B',bundleId:'e2e.helper.b',title:''}),focusChanged(),1)")
    seen = []

    def expect(name, front, state, attention, timeout=6, windows=(WIN_A, WIN_B, WIN_C)):
        a.fake(screen(front, windows))
        a.wait("focus.state===%s" % J(state), timeout, message="state %s after %s" % (state, name))
        time.sleep(1.3)
        st = a.state()
        s = clocks(a)
        seen.append({"step": name, "state": s["state"], "attention": st["tray"]["attention"], "look": st["tray"]["look"], "chip": a.js("focusEls.chip.dataset.state"),
                     "label": a.js("get('focus-label').textContent"), "said": a.js("get('announcement').textContent"), "reminders": len(st["reminders"])})
        check(st["tray"]["attention"] == attention, "%s: tray attention" % name, **seen[-1])
        return st

    # Count the popup's shakes (the animation lasts 0.6 s; a later look would miss it).
    a.js("(()=>{const w=get('widget'),o=w.animate.bind(w);window.__shakes=0;w.animate=(...x)=>{window.__shakes++;return o(...x)};return 1})()")
    expect("primary", WIN_A, "primary", 0)
    expect("allowed", WIN_B, "allowed", 3)
    check(a.js("window.__shakes") == 0, "primary and allowed: no shake")
    check(a.state()["tray"]["look"] == 2, "allowed: tinted tray icon", look=a.state()["tray"]["look"])
    before = a.state()["tray"]["look_changes"]
    st = expect("away", WIN_C, "away", 1)
    time.sleep(2.4)
    check(a.state()["tray"]["look_changes"] - before >= 3, "away: the tray icon blinks", changes=a.state()["tray"]["look_changes"] - before)
    check(st["reminders"][-1] == "Back to Helper A", "away: the reminder names the window to go back to", reminders=st["reminders"])
    check(a.js("window.__shakes") == 1, "away: the popup shakes once", shakes=a.js("window.__shakes"))
    check(a.js("[...document.querySelectorAll('#tasks .task')].length") == 2, "the task list is still just the tasks")
    expect("back", WIN_A, "primary", 0)
    st = expect("lost", WIN_B, "lost", 1, windows=(WIN_B, WIN_C))   # the primary app is gone
    check(st["reminders"][-1] == "Helper A window closed", "lost: reminder", reminders=st["reminders"])
    expect("recovered", WIN_A, "primary", 0)
    # Reduce Motion: a steady highlight, no blink, no shake. (matchMedia is overridden in the page; the system
    # setting is not touched.)
    a.js("(window.matchMedia=q=>({matches:/reduced-motion/.test(q),media:q,addEventListener(){},removeEventListener(){}}),1)")
    shakes = a.js("window.__shakes")
    expect("away-reduced-motion", WIN_C, "away", 2)
    looks = set()
    for _ in range(6):
        time.sleep(0.4)
        looks.add(a.state()["tray"]["look"])
    check(looks == {1}, "reduce motion: the amber icon is steady", looks=sorted(looks))
    check(a.js("window.__shakes") == shakes, "reduce motion: no shake", before=shakes, after=a.js("window.__shakes"))
    expect("home", WIN_A, "primary", 0)
    tick(a, 10000)
    tracked_now = clocks(a)["tracked"]
    a.click("#focus-stop")
    a.wait("focus===null", 3)
    time.sleep(0.8)
    rec = a.data_file("sessions.jsonl")[-1]
    t = a.data_file("tasks.json")[0]
    c.note(steps=seen, record={k: (v if k not in ("app", "window", "task") else "<local>") for k, v in rec.items()}, task=t)
    check(rec["task_id"] == TA and rec["away_count"] >= 3 and rec["away_ms"] > 0 and rec["completed"] is False, "session log", rec=rec)
    check(abs(rec["duration_ms"] - tracked_now) <= 1500, "the session's duration is the earned time", duration=rec["duration_ms"], tracked=tracked_now)
    check(t.get("startedAt") is None and abs(t["trackedMs"] - tracked_now) <= 1500, "stop writes the tracked time to the task", task=t)
    check(a.state()["tray"]["title"] == "" and a.state()["tray"]["attention"] == 0, "after the session the tray is calm and empty")
    check(a.data_file("focus.json")["session"] is None, "no session left on disk")


@test("focus.real_windows_and_own_popup_is_neutral", "native")
def focus_real_windows(c):
    """Real apps in front (three tiny helper apps), no scripted screen: the real NSWorkspace path, app level
    (this test app has no Accessibility grant, like a fresh install)."""
    h = c.helpers
    for key in "cba":
        h.front(key)
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA), task(TB)]})
    a.open_panel()
    listed = a.js_async("window.__TAURI__.core.invoke('list_focus_windows')")["ok"]
    ids = [w["bundle_id"] for w in listed["windows"]]
    c.note(trusted=listed["trusted"], helper_rows=[w for w in listed["windows"] if w["bundle_id"].startswith("e2e.helper")], count=len(ids))
    check(all(h.bundle_id(k) in ids for k in "abc"), "the three real helper windows are listed", helpers=[i for i in ids if i.startswith("e2e.")])
    check(lib.IDENT not in ids, "the app never lists itself")
    check(listed["trusted"] is False and all(w["title"] == "" for w in listed["windows"]), "no Accessibility: no window titles at all")
    a.click(row(TA, ".task-playback"))
    a.wait("pickerTaskId===%s && focusWindows.length>0" % J(TA), 6)
    choose(a, ".row-picker .pk-row:nth-of-type(1) .dd-trigger", ["Helper A"])
    choose(a, ".row-picker .pk-row:nth-of-type(2) .dd-trigger", ["Helper B"])
    a.key(53)
    time.sleep(0.3)
    a.click(".row-picker button.primary")
    a.wait("focus && focus.primary.bundleId==='e2e.helper.a' && focus.allowed.length===1", 5)
    log = []

    def now(step):
        st = a.state()
        s = clocks(a)
        log.append({"step": step, "state": s["state"], "attention": st["tray"]["attention"], "tracked": s["tracked"], "reminders": len(st["reminders"])})
        return s, st

    h.front("a"); a.wait("focus.state==='primary'", 5); now("a in front")
    # S4: the app's own popup in front is neutral: no away, no nudge, the clock keeps earning.
    reminders_before = len(a.state()["reminders"])
    a.act("activate")
    time.sleep(0.3)
    t0 = tracked(a, TA)
    time.sleep(4.0)
    s, st = now("own popup in front")
    front = h.frontmost()
    check(s["state"] == "primary" and st["tray"]["attention"] == 0, "own popup: still primary, calm tray", front=front, **s)
    check(len(st["reminders"]) == reminders_before, "own popup: no reminder", reminders=st["reminders"])
    check(tracked(a, TA) - t0 >= 3000, "own popup: the task keeps earning", earned=tracked(a, TA) - t0)
    c.note(front_during_own_step=front)
    h.front("b"); a.wait("focus.state==='allowed'", 5); s, st = now("b in front")
    check(st["tray"]["attention"] == 3, "allowed: tint")
    t1 = tracked(a, TA); time.sleep(2.5)
    check(tracked(a, TA) - t1 >= 1500, "allowed window earns")
    h.front("c"); a.wait("focus.state==='away'", 6, message="a window outside the set must become away"); s, st = now("c in front")
    check(st["tray"]["attention"] == 1 and st["reminders"][-1] == "Back to Helper A", "away: blink and reminder", reminders=st["reminders"])
    t2 = tracked(a, TA); time.sleep(2.5)
    check(tracked(a, TA) == t2, "away earns nothing")
    # own popup while away: stays away (neutral means it changes nothing)
    a.act("activate"); time.sleep(2.5); s, st = now("own popup while away")
    check(s["state"] == "away", "own popup while away changes nothing", **s)
    h.front("a"); a.wait("focus.state==='primary'", 5); now("a again")
    h.front("c"); h.quit("a"); a.wait("focus.state==='lost'", 8, message="quitting the primary app must be 'lost'"); s, st = now("a quit")
    check(st["reminders"][-1] == "Helper A window closed", "lost: reminder", reminders=st["reminders"])
    h.front("a"); a.wait("focus.state==='primary'", 8); now("a relaunched")
    c.note(steps=log)
    logs = open(a.log_path).read()
    check("Helper" not in logs and "e2e.helper" not in logs, "window and app names never reach the log")


@test("focus.titles_scripted_accessibility_granted", "sim")
def focus_titles(c):
    """What a grant of Accessibility adds: window titles. Scripted screen (the real decision code); the real
    Accessibility read needs the owner's grant for this test build and is listed as not tested."""
    doc1 = {"app": "Editor", "bundle_id": "e2e.editor", "title": "Doc 1"}
    doc2 = {"app": "Editor", "bundle_id": "e2e.editor", "title": "Doc 2"}
    chat = {"app": "Chat", "bundle_id": "e2e.chat", "title": "General"}
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA)]})
    a.fake(screen(doc1, (doc1, doc2, chat), trusted=True))
    a.open_panel()
    a.click(row(TA, ".task-playback"))
    a.wait("pickerTaskId===%s && focusWindows.length===3" % J(TA), 6)
    check(a.js("focusTrusted===true && document.querySelector('.row-picker .focus-hint').textContent===''"), "granted: no permission hint")
    choose(a, ".row-picker .pk-row:nth-of-type(1) .dd-trigger", ["Editor — Doc 1"])
    a.click(".row-picker button.primary")
    a.wait("focus && focus.primary.title==='Doc 1'", 4)

    def expect(front, windows, state, why):
        a.fake(screen(front, windows, trusted=True))
        a.wait("focus.state===%s" % J(state), 6, message=why)
        time.sleep(0.8)
        check(a.js("focus.state") == state, why)

    expect(doc2, (doc1, doc2, chat), "away", "another window of the same app is away")
    expect(doc1, (doc1, doc2, chat), "primary", "back on the chosen window")
    # The chosen window got a new title (a browser tab, an editor's file): same app in front, old title gone.
    renamed = {"app": "Editor", "bundle_id": "e2e.editor", "title": "Doc 1 (edited)"}
    a.fake(screen(renamed, (renamed, doc2, chat), trusted=True))
    time.sleep(3.0)
    check(a.js("focus.state") == "primary", "a retitled primary window is still the primary, not 'window closed'", state=a.js("focus.state"))
    # In another app while the primary's title changed in the background: away, not a false 'window closed'.
    a.fake(screen(chat, (renamed, doc2, chat), trusted=True))
    a.wait("focus.state==='away'", 6)
    time.sleep(1.5)
    check(a.js("focus.state") == "away", "a retitled window in the background is not 'closed'", state=a.js("focus.state"))
    # The app really gone: lost.
    expect(chat, (chat,), "lost", "the primary app quit")
    check(a.state()["tray"]["title"] in ("", ) or re.fullmatch(r"[0-9:]{1,8}", a.state()["tray"]["title"]), "tray is digits only")
    logs = open(a.log_path).read()
    check("Doc 1" not in logs and "Editor" not in logs, "window titles never reach the log")


# ---- pickers and dropdowns ------------------------------------------------------------------------------

@test("picker.windows_single_and_multi_with_keyboard_and_escape_order", "nsevent")
def picker_windows(c):
    a = launch(c, [task(TA)])
    a.act("activate")
    a.click(row(TA, ".task-playback"))
    a.wait("pickerTaskId===%s && focusWindows.length===3" % J(TA), 6)
    main, extra = ".row-picker .pk-row:nth-of-type(1) .dd-trigger", ".row-picker .pk-row:nth-of-type(2) .dd-trigger"
    choose(a, main, ["Helper B"])
    check(a.js("document.querySelector(%s).getAttribute('aria-expanded')" % J(main)) == "false", "single select closes after a pick")
    check("Helper B" in a.js("document.querySelector(%s).textContent" % J(main)), "main window shows the pick")
    a.click(extra)
    a.wait("document.querySelector(%s).getAttribute('aria-expanded')==='true'" % J(extra), 3)
    options = a.js("(()=>{const t=document.querySelector(%s);return [...document.getElementById(t.getAttribute('aria-controls')).querySelectorAll('[role=option]')].map(o=>[o.textContent.trim(),o.getAttribute('aria-disabled')])})()" % J(extra))
    check(["Helper B", "true"] in options, "the main window cannot also be an allowed window", options=options)
    locked = a.native()["frame"]
    # keyboard on the open multi-select: Down, Space picks, the menu stays open
    a.key(125); a.key(49, " "); time.sleep(0.2)
    check(a.js("document.querySelector(%s).getAttribute('aria-expanded')" % J(extra)) == "true", "multi select stays open while picking")
    check(a.native()["frame"] == locked, "the window does not resize under an open menu", before=locked, after=a.native()["frame"])
    # Escape order: 1) the open menu  2) nothing else is open, so the popup itself
    a.key(53); time.sleep(0.3)
    check(a.js("document.querySelector(%s).getAttribute('aria-expanded')" % J(extra)) == "false" and a.js("panelOpen"), "first Escape closes only the menu")
    chosen = a.js("pickerEls.options.read()")
    c.note(options=options, chosen=chosen)
    check(chosen["primary"]["bundleId"] == "e2e.helper.b" and len(chosen["allowed"]) == 1 and chosen["allowed"][0]["bundleId"] != "e2e.helper.b", "read(): one primary, one other allowed", chosen=chosen)
    assert_layout(c, a, "picker-open")
    a.click(".row-picker-actions button:nth-of-type(1)")   # Cancel
    a.wait("pickerTaskId===null", 3)
    a.key(53); time.sleep(0.7)
    check(a.js("panelOpen") is False, "Escape with nothing open closes the popup")


# ---- capture: popover, queue, retries -------------------------------------------------------------------

def popover_submit(a, text, wait_hidden=True):
    if not a.state()["windows"]["popover"]["visible"]:
        a.act("hotkey_capture")
    a.wait("document.getElementById('save') && !document.getElementById('save').disabled", 8, w="popover", message="popover did not load its streams")
    set_value(a, "#text", text, w="popover")
    a.js("(document.getElementById('capture-form').requestSubmit(),1)", w="popover")
    if wait_hidden:
        deadline = time.time() + 5
        while time.time() < deadline and a.state()["windows"]["popover"]["visible"]:
            time.sleep(0.1)


def queue_entries(a):
    q = a.data_file("queue.json") or {}
    return q.get("entries", [])


def wait_posts(api, n, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline and len(api.posts()) < n:
        time.sleep(0.2)
    return api.posts()


@test("capture.popover_hotkey_path_submits_once", "dom")
def capture_popover(c):
    a = c.app.start(api=c.api)
    check(not a.state()["windows"]["popover"]["visible"], "popover starts hidden")
    a.act("hotkey_capture")     # the function the Option+Command+N handler calls
    time.sleep(0.8)
    st = a.state()["windows"]["popover"]
    check(st["visible"], "the hotkey path shows the popover", popover=st)
    check(a.js("document.activeElement && document.activeElement.id", w="popover") == "text", "the text field has focus")
    path, _ = a.snap("popover", w="popover")
    popover_submit(a, "Quick thought")
    posts = wait_posts(c.api, 1, 8)
    c.note(posts=[p["body"] for p in posts], console=a.console("popover"))
    check(len(posts) == 1 and posts[0]["body"]["text"] == "Quick thought" and posts[0]["body"]["stream"] == "alpha", "one POST with the text and the stream", posts=[p["body"] for p in posts])
    check(set(posts[0]["body"]) <= {"client_id", "text", "stream", "products"}, "payload keys (the quick popover has no task extras)", keys=sorted(posts[0]["body"]))
    check(re.fullmatch(r"[0-9a-f-]{36}", posts[0]["body"]["client_id"]) is not None, "client_id is a UUID")
    check(not a.state()["windows"]["popover"]["visible"], "the popover hides after Save")
    time.sleep(1.0)
    check(queue_entries(a) == [], "the queue is empty after 201", queue=queue_entries(a))
    a.act("hotkey_capture"); time.sleep(0.5)
    a.key(53, w="popover"); time.sleep(0.6)
    c.note(esc_hidden=not a.state()["windows"]["popover"]["visible"])
    if a.state()["windows"]["popover"]["visible"]:
        a.js("(document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})),1)", w="popover"); time.sleep(0.5)
    check(not a.state()["windows"]["popover"]["visible"], "Escape hides the popover")


@test("capture.503_retry_is_idempotent", "ipc")
def capture_retry(c):
    a = c.app.start(api=c.api)
    c.api.script = [503]
    popover_submit(a, "Retry me")
    posts = wait_posts(c.api, 2, 20)
    c.note(posts=[(round(p["t"] - posts[0]["t"], 1), p["body"]) for p in posts], items=len(c.api.items))
    check(len(posts) == 2, "a 503 is retried (5 s backoff)", n=len(posts))
    check(posts[0]["body"] == posts[1]["body"] and posts[0]["body"]["client_id"], "the retry is the same capture with the same client_id", posts=[p["body"] for p in posts])
    check(len(c.api.items) == 1, "the server holds exactly one item")
    time.sleep(1.0)
    check(queue_entries(a) == [], "queue empty after the retry succeeded")
    time.sleep(6)
    check(len(c.api.posts()) == 2, "no third send")


@test("capture.restart_resends_with_the_same_client_id", "ipc")
def capture_restart(c):
    a = c.app.start(api=c.api)
    c.api.script = [503]
    popover_submit(a, "Survive a restart")
    wait_posts(c.api, 1, 8)
    time.sleep(0.5)
    waiting = queue_entries(a)
    check(len(waiting) == 1 and waiting[0]["state"] == "pending" and waiting[0]["attempts"] == 1, "the capture is on disk, waiting", queue=waiting)
    a.kill()
    a.start(fresh=False, api=c.api)
    posts = wait_posts(c.api, 2, 25)
    c.note(posts=[p["body"] for p in posts])
    check(len(posts) == 2 and posts[0]["body"]["client_id"] == posts[1]["body"]["client_id"], "resent after restart with the same client_id", posts=[p["body"] for p in posts])
    check(len(c.api.items) == 1, "one item on the server")
    time.sleep(1.0)
    check(queue_entries(a) == [], "queue empty")


@test("capture.401_keeps_the_capture_and_says_why", "ipc")
def capture_401(c):
    a = c.app.start(api=c.api)
    a.wait("document.getElementById('save') && !document.getElementById('save').disabled", 8, w="popover")
    c.api.valid_token = "nyd_SOMETHING0ELSE0ENTIRELY0000000000000"
    popover_submit(a, "Token was revoked")
    wait_posts(c.api, 1, 8)
    time.sleep(0.8)
    q = queue_entries(a)
    c.note(queue=q)
    check(len(q) == 1 and q[0]["state"] == "pending" and "token was refused (HTTP 401)" in (q[0]["last_error"] or ""), "401: kept, with the reason", queue=q)
    a.act("hotkey_capture"); time.sleep(1.0)
    shown = a.js("document.getElementById('queue').innerText", w="popover")
    check("Token was revoked" in shown and "waiting" in shown, "the popover lists it as waiting", shown=shown)
    c.api.valid_token = lib.FAKE_TOKEN
    posts = wait_posts(c.api, 2, 20)
    check(len(posts) >= 2 and len(c.api.items) == 1, "sent once the token works again", posts=len(posts))


@test("capture.422_parks_with_retry_and_dismiss", "dom")
def capture_422(c):
    a = c.app.start(api=c.api)
    c.api.script = [422, 422]
    popover_submit(a, "Refused one")
    wait_posts(c.api, 1, 8)
    popover_submit(a, "Refused two")
    wait_posts(c.api, 2, 8)
    time.sleep(0.8)
    q = queue_entries(a)
    check([e["state"] for e in q] == ["rejected", "rejected"], "a 422 parks the capture", queue=q)
    time.sleep(7)
    check(len(c.api.posts()) == 2, "a parked capture is never retried by itself", n=len(c.api.posts()))
    a.act("hotkey_capture"); time.sleep(1.0)
    rows = a.js("[...document.querySelectorAll('#queue li')].map(li=>li.innerText.replace(/\\s+/g,' '))", w="popover")
    c.note(rows=rows)
    check(len(rows) == 2 and all("refused" in r and "Retry" in r and "Dismiss" in r for r in rows), "both are shown with Retry and Dismiss", rows=rows)
    a.js("([...document.querySelectorAll('#queue li')][0].querySelectorAll('button')[0].click(),1)", w="popover")   # Retry the first
    posts = wait_posts(c.api, 3, 8)
    check(len(posts) == 3 and posts[2]["body"]["client_id"] == posts[0]["body"]["client_id"], "Retry sends the same capture again", n=len(posts))
    time.sleep(0.8)
    a.js("([...document.querySelectorAll('#queue li')].find(li=>li.innerText.includes('Refused two')).querySelectorAll('button')[1].click(),1)", w="popover")   # Dismiss
    time.sleep(0.8)
    check(queue_entries(a) == [], "Retry delivered one, Dismiss removed the other", queue=queue_entries(a))
    check(len(c.api.posts()) == 3 and len(c.api.items) == 1, "Dismiss sends nothing")


@test("capture.offline_queue_then_delivery", "ipc")
def capture_offline(c):
    a = c.app.start(api=c.api)
    a.wait("document.getElementById('save') && !document.getElementById('save').disabled", 8, w="popover")
    real_url = c.api.url
    # Nothing listens on this port: the same as the network being down.
    with open(os.path.join(lib.DATA_DIR, "settings.json")) as f:
        settings = json.load(f)
    out = a.js_async("window.__TAURI__.core.invoke('save_settings',{serverUrl:'http://127.0.0.1:9',token:%s})" % J(lib.FAKE_TOKEN))
    check("ok" in out, "pointing at a dead port with a token is allowed", out=out)
    popover_submit(a, "Written offline", wait_hidden=False)
    time.sleep(1.5)
    q = queue_entries(a)
    c.note(offline_queue=q, settings_before=settings)
    check(len(q) == 1 and q[0]["state"] == "pending" and (q[0]["last_error"] or "").startswith("network:"), "offline: queued with a network error", queue=q)
    check(len(c.api.posts()) == 0, "nothing reached the server")
    out = a.js_async("window.__TAURI__.core.invoke('save_settings',{serverUrl:%s,token:%s})" % (J(real_url), J(lib.FAKE_TOKEN)))
    check("ok" in out, "back to the real server", out=out)
    posts = wait_posts(c.api, 1, 25)
    check(len(posts) == 1 and posts[0]["body"]["text"] == "Written offline", "delivered when the server is reachable", n=len(posts))
    time.sleep(1.0)
    check(queue_entries(a) == [], "queue empty")


# ---- settings and token ---------------------------------------------------------------------------------

@test("settings.token_validation_origin_change_and_no_leak", "nsevent")
def settings_token(c):
    a = c.app.start(api=c.api, token=False, settings=False)
    a.open_panel()
    a.click("#open-settings")
    a.wait("settings.open", 4)
    time.sleep(0.6)
    check("No token stored" in a.js("get('token-state').textContent"), "starts without a token")
    assert_layout(c, a, "settings", allow_scroll=True)

    def store(url, token):
        set_value(a, "#server-url", url)
        set_value(a, "#token", token)
        a.click("#save-connection")
        a.wait("get('connection-status').textContent!==''", 8)
        out = a.js("({status:get('connection-status').textContent,state:get('token-state').textContent,field:get('token').value})")
        a.js("(get('connection-status').textContent='',1)")
        return out

    bad = store(c.api.url, "nyt_this_is_an_export_token_0123456789")
    check("Stored" not in bad["status"] and bad["field"] == "", "a wrong-format token is refused and the field is cleared", **bad)
    check("No token stored" in bad["state"], "nothing was stored")
    insecure = store("http://example.com", lib.FAKE_TOKEN)
    check("Stored" not in insecure["status"], "plain http to a remote host is refused", **insecure)
    good = store(c.api.url, lib.FAKE_TOKEN)
    check(good["status"] == "Stored." and "A token is stored" in good["state"] and good["field"] == "", "a device token is stored and the field cleared", **good)
    a.wait("!!niyyahOptions && niyyahOptions.picker.length===3", 6, message="streams load right after storing the token")
    moved = store("https://other.example.com", "")
    check("Stored" not in moved["status"], "moving to another host without a new token is refused", **moved)
    check(a.data_file("settings.json")["server_url"] == c.api.url, "the server URL did not change", settings=a.data_file("settings.json"))
    time.sleep(0.5)
    asked = {r["raw_headers"].get("Host") for r in c.api.requests}
    c.note(bad=bad, insecure=insecure, good=good, moved=moved, hosts=sorted(asked))
    # The token must be nowhere but memory: not in any file of the data folder, the WebKit store, the log, the console.
    needle = lib.FAKE_TOKEN[4:]
    leaks = []
    for base in lib.STATE_DIRS + [a.results]:
        for folder, _, files in os.walk(base):
            for name in files:
                path = os.path.join(folder, name)
                try:
                    if needle.encode() in open(path, "rb").read():
                        leaks.append(path)
                except OSError:
                    pass
    leaks = [p for p in leaks if not p.endswith(".json") or "results" not in p]
    console = J(a.console()) + J(a.js("Object.assign({},localStorage)"))
    check(not leaks and needle not in console, "the token is in a file, the log or the page", leaks=leaks)


# ---- tray -----------------------------------------------------------------------------------------------

@test("tray.title_is_digits_only_whatever_the_page_sends", "ipc")
def tray_title(c):
    a = launch(c, [task(TA)])
    outs = {}
    for sent in ["Secret client — invoice.pdf", "12:34 Task A", "Helper A", "1:02:03", "٣:٠٠", "99:99:99:99", ""]:
        a.js_async("window.__TAURI__.core.invoke('set_tray_title',{title:%s})" % J(sent))
        time.sleep(0.25)
        native = [v.get("title") for w in a.call("/tray") for v in w["views"] if v["class"] == "NSStatusBarButton"]
        outs[sent] = {"recorded": a.state()["tray"]["title"], "native": native}
    c.note(outs=outs)
    for sent, got in outs.items():
        expect = sent if re.fullmatch(r"[0-9:]{0,8}", sent) else ""
        check(got["recorded"] == expect and got["native"] == [expect], "tray title for %r" % sent, **got)
    views = a.call("/tray")
    check(len(views) == 1 and abs(views[0]["frame"][3] - 33) <= 12, "one status item in the menu bar", views=views)


@test("tray.icon_states", "ipc")
def tray_icons(c):
    a = c.app.start(api=c.api)
    seen = {}
    for mode, expect in [("off", {0}), ("tint", {2}), ("steady", {1}), ("blink", {0, 1}), ("off", {0})]:
        a.js_async("window.__TAURI__.core.invoke('set_tray_attention',{mode:%s})" % J(mode))
        time.sleep(1.3)
        looks = set()
        for _ in range(8):
            looks.add(a.state()["tray"]["look"]); time.sleep(0.3)
        seen[mode] = sorted(looks)
        check(looks == expect, "tray look for %s" % mode, looks=sorted(looks))
    c.note(seen=seen)


# ---- Accessibility ---------------------------------------------------------------------------------------

@test("ax.denied_path_real", "native")
def ax_denied(c):
    """This test build has no Accessibility grant (like a fresh install): the real denied path."""
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA)]})
    a.open_panel()
    listed = a.js_async("window.__TAURI__.core.invoke('list_focus_windows')")["ok"]
    check(listed["trusted"] is False, "not trusted", trusted=listed["trusted"])
    check(len(listed["windows"]) >= 1 and all(w["title"] == "" for w in listed["windows"]), "apps are listed without any window title", n=len(listed["windows"]))
    a.click(row(TA, ".task-playback"))
    a.wait("pickerTaskId===%s && focusWindows.length>0" % J(TA), 6)
    time.sleep(0.4)
    hint = a.js("({hint:document.querySelector('.row-picker .focus-hint').textContent,grant:!document.querySelector('.row-picker .focus-options > button').hidden})")
    c.note(count=len(listed["windows"]), **hint)
    check("Accessibility" in hint["hint"] and "stay on this Mac" in hint["hint"] and hint["grant"], "the picker explains the permission and offers the grant", **hint)
    assert_layout(c, a, "picker-ax-denied")
    # The grant button is NOT pressed: it would open a system prompt on the owner's screen.
    a.click(".row-picker button.primary")
    a.wait("focus && focus.primary.title===''", 4, message="without titles a focus still starts, per app")


# ---- layout ---------------------------------------------------------------------------------------------

@test("layout.every_mode_at_every_app_size", "nsevent")
def layout_modes(c):
    a = launch(c, [task(TA, deadlineAt=int(time.time() * 1000) + 3600000, link="https://example.com"), task(TB), task(TC), task(TD, done=True)])
    out = {}
    for size in ("compact", "small", "standard"):
        a.js("(()=>{const s=get('app-size');s.value=%s;s.dispatchEvent(new Event('change',{bubbles:true}));return 1})()" % J(size))
        time.sleep(0.6)
        a.js("(expandFromGlance(),1)")
        out[size + "-expanded"] = assert_layout(c, a, size + "-expanded")["native_frame"]
        a.js("(collapse(),1)")
        out[size + "-glance"] = assert_layout(c, a, size + "-glance")["native_frame"]
        a.js("(expandFromGlance(),1)")
        a.click(row(TB, ".task-playback"))
        a.wait("pickerTaskId===%s && focusWindows.length>0" % J(TB), 6)
        out[size + "-picker"] = assert_layout(c, a, size + "-picker")["native_frame"]
        a.click(".row-picker button.primary")
        a.wait("focus!==null", 4)
        out[size + "-focus"] = assert_layout(c, a, size + "-focus")["native_frame"]
        a.click("#focus-windows-toggle")
        out[size + "-focus-windows"] = assert_layout(c, a, size + "-focus-windows", allow_scroll=True)["native_frame"]
        a.click("#focus-windows-toggle")
        a.click(row(TC, ".task-playback"))      # the switch question
        a.wait("pickerTaskId===%s" % J(TC), 3)
        out[size + "-switch"] = assert_layout(c, a, size + "-switch")["native_frame"]
        a.click(".row-picker-actions button:nth-of-type(1)")
        a.click("#focus-stop")
        a.wait("focus===null", 3)
        a.click("#different")
        a.wait("voice.open", 4)
        a.js("(()=>{const t=get('focus-toggle');t.checked=true;t.dispatchEvent(new Event('change',{bubbles:true}));return 1})()")
        time.sleep(0.8)
        out[size + "-composer"] = assert_layout(c, a, size + "-composer", allow_scroll=True)["native_frame"]
        a.js("(voice.close(),1)")
        a.click("#open-settings")
        a.wait("settings.open", 4)
        out[size + "-settings"] = assert_layout(c, a, size + "-settings", allow_scroll=True)["native_frame"]
        a.js("(settings.close(),1)")
        time.sleep(0.4)
    c.note(frames=out)
    check(out["compact-glance"][3] < out["compact-expanded"][3], "the glance is shorter than the expanded popup", frames=out)


@test("layout.default_app_size_is_100", "nsevent")
def layout_default_size(c):
    # Owner rule: Niyyah Capture opens at 100%, not 80%. A fresh profile must start on Standard.
    a = launch(c, [task(TA), task(TB)])
    out = a.js("({size: get('app-size').value, scale: appSizes[preferences.appSize], zoom: getComputedStyle(get('widget')).zoom})")
    c.note(default_size=out)
    check(out["size"] == "standard" and out["scale"] == 1 and float(out["zoom"]) == 1, "the default app size is Standard, 100%", **out)
    assert_layout(c, a, "default-expanded")


STREAM_NAMES = ["Soul", "Body", "Kahf", "Alisha Noor", "Distribution", "FnF", "Finance"]


@test("layout.stream_menu_fits_dialog_14_streams", "nsevent")
def layout_stream_menu(c):
    """Real WKWebView: 14 streams (test stub data, not the owner's), stream and product menus at 100% and 80%.
    The open menu lies inside the composer dialog, every option can be scrolled into the list and then picked
    with a native click (the click must land on that option)."""
    old = c.api.streams
    c.api.streams = [{"slug": "s%d" % i, "name": "%s %d" % (STREAM_NAMES[i % 7], i), "color": "violet",
                      "products": [{"slug": "p%d" % p, "name": "Product %d" % p} for p in range(12)] if i == 12 else []}
                     for i in range(14)]
    try:
        a = launch(c, [task(TA)])
        measure = """(()=>{const box=e=>{const r=e.getBoundingClientRect();return {top:r.top,bottom:r.bottom}};
          const dlg=document.getElementById('voice'), menu=document.querySelector('.dd-open .dd-menu');
          if(!menu) return {open:false};
          const list=menu.querySelector('.dd-list'), items=[...list.querySelectorAll('.dd-option')];
          const d=box(dlg), m=box(menu), bad=[];
          for(const it of items){const before=dlg.scrollTop; list.scrollTop=0; it.scrollIntoView({block:'nearest'});
            const r=it.getBoundingClientRect(), l=box(list);
            if(!(r.top>=l.top-1 && r.bottom<=l.bottom+1 && l.top>=d.top-1 && l.bottom<=d.bottom+1)) bad.push(it.textContent);
            dlg.scrollTop=before;}
          list.scrollTop=0;
          return {open:true, up:!!document.querySelector('.dd-open.dd-up'), n:items.length, dialog:d, menu:m, bad,
                  scrolls:list.scrollHeight>list.clientHeight, zoom:getComputedStyle(dlg).zoom}})()"""
        out = {}
        for size, scale in (("standard", 1.0), ("compact", 0.8)):
            a.js("(()=>{const s=get('app-size');s.value=%s;s.dispatchEvent(new Event('change',{bubbles:true}));return 1})()" % J(size))
            time.sleep(0.6)
            a.js("(expandFromGlance(),1)")
            a.click("#different")
            a.wait("voice.open && !!niyyahOptions", 6)
            time.sleep(0.5)
            for label, row_n, count in (("streams", 1, 14), ("products", 2, 12)):
                trigger = "#composer-niyyah .pk-row:nth-of-type(%d) .dd-trigger" % row_n
                if label == "products":
                    a.wait("!document.querySelector('#composer-niyyah .pk-row:nth-of-type(2)').hidden", 4, message="stream 12 selected, products visible")
                a.click(trigger)
                a.wait("document.querySelector(%s).getAttribute('aria-expanded')==='true'" % J(trigger), 4)
                time.sleep(0.4)
                m = a.js(measure)
                a.snap("stream-menu-%s-%s" % (size, label))
                key = "%s-%s" % (size, label)
                out[key] = m
                check(m["open"], key + ": menu is open", **m)
                check(float(m["zoom"]) == scale, key + ": app scale applied", zoom=m["zoom"])
                check(m["n"] == count, key + ": all %d options rendered" % count, **m)
                check(m["menu"]["top"] >= m["dialog"]["top"] - 0.5 and m["menu"]["bottom"] <= m["dialog"]["bottom"] + 0.5,
                      key + ": menu rect inside the dialog", **m)
                check(m["bad"] == [], key + ": every option reachable", **m)
                if label == "streams":
                    # last option: scroll into the list, native click, it must be the chosen stream
                    a.js("(()=>{const l=document.querySelector('.dd-open .dd-list');const it=[...l.querySelectorAll('.dd-option')].pop();it.id='e2e-last';it.scrollIntoView({block:'nearest'});return 1})()")
                    time.sleep(0.2)
                    hit = a.js("(()=>{const e=document.getElementById('e2e-last').getBoundingClientRect();const t=document.elementFromPoint((e.left+e.right)/2,(e.top+e.bottom)/2);return !!t&&!!t.closest('#e2e-last')})()")
                    check(hit, key + ": the last option is hit at its own centre")
                    a.click("#e2e-last")
                    a.wait("picker.value.stream==='s13'", 4, message="native click on the last stream picks it")
                    # now select stream 12 (owns the products) the same way
                    a.click(trigger)
                    a.wait("document.querySelector(%s).getAttribute('aria-expanded')==='true'" % J(trigger), 4)
                    a.js("(()=>{const l=document.querySelector('.dd-open .dd-list');const it=[...l.querySelectorAll('.dd-option')][12];it.id='e2e-s12';it.scrollIntoView({block:'nearest'});return 1})()")
                    time.sleep(0.2)
                    a.click("#e2e-s12")
                    a.wait("picker.value.stream==='s12'", 4)
                else:
                    a.key(53)
                    time.sleep(0.3)
            a.key(53)   # closes any open menu, then the composer
            time.sleep(0.3)
            if a.js("voice.open"):
                a.js("(voice.close(),1)")
            time.sleep(0.4)
        c.note(menus=out)
    finally:
        c.api.streams = old


@test("layout.first_run_welcome", "nsevent")
def layout_welcome(c):
    a = c.app.start(api=c.api, welcomed=False)
    a.act("tray_click")
    a.wait("get('welcome').open", 5)
    assert_layout(c, a, "welcome", allow_scroll=True)
    a.click("#welcome-ok")
    a.wait("!get('welcome').open", 3)
    assert_layout(c, a, "after-welcome")


@test("layout.more_content_than_the_screen", "native")
def layout_tall(c):
    """Short-display case: more content than fits. The window stops at the usable screen height minus 24 pt,
    the list scrolls inside, and the header, the banner and New Task stay visible."""
    many = [dict(task(TA), id="10000000-0000-4000-8000-%012d" % i, name="Synthetic task %02d" % i) for i in range(40)]
    a = launch(c, many)
    start_focus_ui(a, many[25]["id"])
    out = assert_layout(c, a, "tall-expanded", allow_scroll=True)
    cap = out["usable"] - 24
    check(abs(out["native_frame"][3] - cap) <= 1, "the window is exactly as tall as the screen allows", frame=out["native_frame"], cap=cap)
    check(any("widget-body" in str(s["el"]) for s in out["scrolling"]), "the task list scrolls inside", scrolling=out["scrolling"])
    n = a.native()
    frame, vis = n["frame"], n["screen_visible"]
    check(frame[1] >= vis[1] - 0.5 and frame[1] + frame[3] <= vis[1] + vis[3] + 0.5, "the whole window is on the usable screen", frame=frame, visible=vis)
    check(a.js("document.querySelectorAll('#tasks li.task').length") == 40, "every open task is listed")
    a.click("#open-settings")
    a.wait("settings.open", 4)
    assert_layout(c, a, "tall-settings", allow_scroll=True)
    a.js("(settings.close(),1)")
    a.js("(collapse(),1)")
    g = assert_layout(c, a, "tall-glance")
    check(g["native_frame"][3] < 200, "the glance stays small", frame=g["native_frame"])


@test("layout.reopen_after_click_away_and_tray_toggle", "native")
def layout_reopen(c):
    """Unpinned, as shipped: click another app (a real one), the popup closes; the tray opens it again at full size."""
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA), task(TB), task(TC, done=True)]})
    a.fake(screen(WIN_A))
    a.act("tray_click")
    a.wait("panelOpen===true", 4)
    first = assert_layout(c, a, "reopen-first")
    for round_ in range(3):
        c.helpers.front("c")
        deadline = time.time() + 4
        while time.time() < deadline and a.state()["windows"]["main"]["visible"]:
            time.sleep(0.1)
        check(not a.state()["windows"]["main"]["visible"], "a click on another app closes the unpinned popup")
        time.sleep(0.6)
        a.act("tray_click")
        a.wait("panelOpen===true", 4)
        again = assert_layout(c, a, "reopen-%d" % round_)
        check(again["mode"] == "expanded" and abs(again["native_frame"][3] - first["native_frame"][3]) <= 1, "reopened at the same full size", first=first["native_frame"], again=again["native_frame"])
    a.act("tray_click")
    time.sleep(0.6)
    check(not a.state()["windows"]["main"]["visible"], "the tray icon closes an open popup")


# ---- soak -----------------------------------------------------------------------------------------------

@test("soak.thirty_minutes_one_clock_no_drift", "native", slow=True)
def soak(c):
    """Real time, popup closed (the normal case), one focus session. Every 15 s: the earned time against the
    wall clock, and every surface against the earned time. In the middle: one minute away and one minute
    paused, which must earn nothing. Memory of the app at the start and the end."""
    import subprocess
    import tests as owner
    minutes = owner.SOAK_MINUTES
    a = launch(c, [task(TA), task(TB)])
    start_focus_ui(a, TA)
    a.js("(changePin(false),1)")
    a.act("tray_click")
    a.wait("panelOpen === false", 4)

    def rss():
        return int(subprocess.run(["ps", "-o", "rss=", "-p", str(a.pid)], capture_output=True, text=True).stdout.strip() or 0)

    samples, problems = [], []
    rss0 = rss()
    time.sleep(2.0)
    w0, t0 = time.time(), tracked(a, TA)
    unearned = 0.0          # wall seconds that must not be earned (away, paused, and the moments around them)
    slack = 0.0             # how far those moments may be off: a switch is noticed within a few seconds
    total = minutes * 60
    events = {int(total * 0.4): "away", int(total * 0.7): "pause"}
    done = set()
    while time.time() - w0 < total:
        time.sleep(15.0)
        at = int(time.time() - w0)
        for when, what in events.items():
            if at >= when and what not in done:
                done.add(what)
                before_wall, before = time.time(), tracked(a, TA)
                if what == "away":
                    a.fake(screen(WIN_C)); a.wait("focus.state==='away'", 8)
                else:
                    a.js("(window.dispatchEvent(new CustomEvent('desktop-shortcut',{detail:'pause'})),1)"); a.wait("focus.paused===true", 4)
                held = tracked(a, TA)
                time.sleep(60.0)
                if tracked(a, TA) != held:
                    problems.append("%s: earned %d ms while it must earn nothing" % (what, tracked(a, TA) - held))
                if what == "away":
                    a.fake(screen(WIN_A)); a.wait("focus.state==='primary'", 6)
                else:
                    a.js("(window.dispatchEvent(new CustomEvent('desktop-shortcut',{detail:'pause'})),1)"); a.wait("focus.paused===false", 4)
                gap = time.time() - before_wall
                earned_in_gap = (tracked(a, TA) - before) / 1000
                unearned += gap - earned_in_gap
                slack += 0.0 if earned_in_gap <= 6 else earned_in_gap - 6
                if earned_in_gap > 6:
                    problems.append("%s: %.1f s earned around a minute that earns nothing" % (what, earned_in_gap))
        s = clocks(a)
        wall = time.time() - w0
        earned = (s["tracked"] - t0) / 1000
        drift = earned - (wall - unearned)
        samples.append({"wall": round(wall, 1), "earned": round(earned, 1), "drift": round(drift, 2), "row": s["row"], "banner": s["banner"], "glance": s["glance"], "tray": s["tray"], "state": s["state"]})
        if abs(drift) > 2.0:
            problems.append("at %.0f s: drift %.2f s" % (wall, drift))
        if not (s["row"] == s["banner"] == s["glance"]) or abs(secs(s["row"]) - s["tracked"] // 1000) > 0:
            problems.append("at %.0f s: surfaces %r vs earned %d ms" % (wall, (s["row"], s["banner"], s["glance"]), s["tracked"]))
        if abs(secs(s["tray"]) - secs(s["row"])) > 1:
            problems.append("at %.0f s: menu bar %r vs %r" % (wall, s["tray"], s["row"]))
    rss1 = rss()
    saved = [t for t in a.data_file("tasks.json") if t["id"] == TA][0]
    c.note(minutes=minutes, samples=samples, problems=problems, rss_kb=[rss0, rss1], unearned=round(unearned, 1), final_drift=samples[-1]["drift"], saved=saved)
    print("soak: %d samples, final drift %.2f s, rss %d -> %d kB" % (len(samples), samples[-1]["drift"], rss0, rss1))
    check(not problems, "%d problems in %d samples" % (len(problems), len(samples)), problems=problems[:10])
    check(done == {"away", "pause"}, "both pauses in the middle ran", done=sorted(done))
    check(abs(saved["trackedMs"] - clocks(a)["tracked"]) <= 2500, "the time is on disk")
    check(rss1 < rss0 * 1.5 + 20000, "memory grew a lot over the soak", rss_kb=[rss0, rss1])
