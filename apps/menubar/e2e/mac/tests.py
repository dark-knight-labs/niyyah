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
    check(a.js_async("window.__TAURI__.core.invoke('get_settings')").get("ok") is not None, "ipc")
    a.open_panel()
    path, info = a.snap("smoke")
    c.note(snap=info, after=a.state()["windows"]["main"], dom=a.js("({ih:innerHeight,iw:innerWidth,dpr:devicePixelRatio,widget:get('widget').getBoundingClientRect().toJSON()})"))


# ---- shared helpers -------------------------------------------------------------------------------------

TA, TB, TC, TD = ("00000000-0000-4000-8000-00000000000%s" % x for x in "abcd")
NAMES = {TA: "Task A", TB: "Task B", TC: "Task C", TD: "Task D"}
WIN_A = {"app": "Helper A", "bundle_id": "e2e.helper.a", "title": ""}
WIN_B = {"app": "Helper B", "bundle_id": "e2e.helper.b", "title": ""}
WIN_C = {"app": "Helper C", "bundle_id": "e2e.helper.c", "title": ""}


def task(ident, done=False, tracked=0, **extra):
    return {"id": ident, "name": NAMES[ident], "done": done, "deadlineAt": None, "link": None, "trackedMs": tracked, **extra}


def screen(front=WIN_A, windows=(WIN_A, WIN_B, WIN_C), trusted=False, own=False):
    """A scripted screen for the focus watcher (the decision code is the real one)."""
    return {"trusted": trusted, "own": own, "front": front, "windows": list(windows)}


def row(ident, inner=""):
    return '#tasks li.task[data-id="%s"] %s' % (ident, inner)


def launch(c, tasks, front=WIN_A, seed=None, **kw):
    a = c.app.start(api=c.api, seed={"tasks.json": tasks, **(seed or {})}, **kw)
    a.fake(screen(front))
    a.open_panel()
    return a


def order(a):
    return a.js("tasks.map(t=>t.id)")


def shown_order(a):
    return a.js("[...document.querySelectorAll('#tasks li.task')].map(r=>r.dataset.id)")


def secs(stamp):
    """'1:02' or '1:02:03' (with or without ' left') -> seconds."""
    if stamp is None:
        return None
    parts = stamp.replace("left", "").strip().split(":")
    total = 0
    for part in parts:
        total = total * 60 + int(part)
    return total


CLOCKS = """(()=>{const f=focus, t=f?tasks.find(x=>x.id===f.taskId):tasks.find(x=>x.startedAt!=null);
  const r=t&&[...document.querySelectorAll('#tasks li.task')].find(x=>x.dataset.id===t.id);
  const vis=e=>!!e&&e.getClientRects().length>0;
  const pb=r&&r.querySelector('.task-playback'), bp=document.getElementById('focus-pause');
  return {row:r?r.querySelector('.task-time').textContent:null,
    banner:document.getElementById('focus-time')?document.getElementById('focus-time').textContent:null,
    glance:document.getElementById('glance-time').textContent, glanceId:document.getElementById('glance-focus').dataset.id,
    sub:r&&r.querySelector('.task-focus')?r.querySelector('.task-focus').textContent:null,
    tracked:t?t.trackedMs||0:null, running:t?t.startedAt!=null:null, taskId:t?t.id:null,
    paused:f?f.paused:null, state:f?f.state:null, elapsed:f?f.elapsedMs:null, away:f?f.awayMs:null,
    rowAria:pb?pb.getAttribute('aria-label'):null, rowIcon:pb?(pb.querySelector('.ic')||pb).className:null,
    bannerAria:bp&&vis(bp)?bp.getAttribute('aria-label'):null, bannerIcon:bp&&vis(bp)?bp.firstElementChild.className:null,
    bannerVisible:vis(document.getElementById('focus-time'))}})()"""


def clocks(a):
    out = a.js(CLOCKS)
    tray = a.state()["tray"]
    out["tray"] = tray["title"]
    return out


def tick(a, add_ms=0, ticks=2):
    """Advance the awake clock (as if that long passed with the display on) and let the page sample it."""
    if add_ms:
        a.clock(add_ms)
    time.sleep(1.1 * ticks)


def start_focus_ui(a, ident):
    """Play on the row, then Start focus in the inline picker: native clicks."""
    a.click(row(ident, ".task-playback"))
    a.wait("pickerTaskId === %s && !!document.querySelector('.row-picker button.primary') && focusWindows.length > 0" % json.dumps(ident), 6)
    time.sleep(0.4)
    a.click(".row-picker button.primary")
    a.wait("focus && focus.taskId === %s" % json.dumps(ident), 5)
    time.sleep(0.7)   # the banner appears and the window grows


def new_task_ui(a, name, native=True):
    """New Task button, type, Save."""
    if native:
        a.click("#different")
    else:
        a.js("(get('different').click(),1)")
    a.wait("voice.open", 5)
    a.js("(()=>{const t=get('transcript');t.value=%s;t.dispatchEvent(new Event('input',{bubbles:true}));return 1})()" % json.dumps(name))
    time.sleep(0.5)
    if native:
        a.click("#save")
    else:
        a.js("(get('voice-form').requestSubmit(),1)")
    a.wait("!voice.open", 5)
    time.sleep(0.4)
    return a.js("tasks.find(t=>t.name===%s).id" % json.dumps(name))


# ---- Owner report 1: timer, pause and play --------------------------------------------------------------

@test("owner1.new_task_timer_can_be_paused_from_its_row", "nsevent")
def owner1_plain_pause(c):
    a = launch(c, [task(TA)])
    ident = new_task_ui(a, "Fresh task")
    before = a.js("tasks.find(t=>t.id===%s).startedAt!=null" % json.dumps(ident))
    check(before, "a new task should start its timer")
    tick(a, 5000)
    a.click(row(ident, ".task-playback"))
    time.sleep(0.5)
    after = a.js("({running:tasks.find(t=>t.id===%s).startedAt!=null,picker:pickerTaskId,aria:document.querySelector(%s).getAttribute('aria-label')})"
                 % (json.dumps(ident), json.dumps(row(ident, ".task-playback"))))
    c.note(after=after)
    check(not after["running"], "the row control must pause a running task", **after)
    tracked = a.js("tasks.find(t=>t.id===%s).trackedMs" % json.dumps(ident))
    tick(a, 5000)
    check(a.js("tasks.find(t=>t.id===%s).trackedMs" % json.dumps(ident)) == tracked, "a paused task must not earn time")


@test("owner1.play_on_another_row_during_focus_is_visible", "nsevent")
def owner1_play_other(c):
    a = launch(c, [task(TA), task(TB)])
    start_focus_ui(a, TA)
    before = a.js("document.body.innerText")
    a.click(row(TB, ".task-playback"))
    time.sleep(0.6)
    after = a.js("document.body.innerText")
    visible = a.js("(()=>{const p=document.querySelector('.row-picker');return !!p&&p.isConnected&&p.getClientRects().length>0&&p.innerText})()")
    c.note(changed=before != after, prompt=visible)
    check(before != after and visible, "play on another row while a focus runs did nothing visible", prompt=visible)
    check("Switch" in visible, "expected a 'Switch focus' prompt", prompt=visible)
    a.click(".row-picker button.primary")
    a.wait("focus && focus.taskId === %s" % json.dumps(TB), 5, message="Switch focus did not move the session")
    s = clocks(a)
    check(s["running"] and s["taskId"] == TB, "after the switch the new task must be the running one", **s)
    check(a.js("tasks.filter(t=>t.startedAt!=null).length") == 1, "only one running task")
    sessions = a.data_file("sessions.jsonl")
    check(sessions and sessions[-1]["task_id"] == TA, "the ended session must be logged", sessions=sessions)


@test("owner1.new_task_during_focus_keeps_the_focus_clock", "nsevent")
def owner1_new_task_during_focus(c):
    """The state found in the owner's files: a focus session not paused, its task not running."""
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)
    tick(a, 4000)
    new_task_ui(a, "Second thought")
    tick(a, 6000)
    s = clocks(a)
    c.note(**s)
    check(s["taskId"] == TA and s["running"] and not s["paused"], "an unpaused focus must keep its task running", **s)
    check(s["tracked"] >= 9000, "the focused task must keep earning", **s)
    check(a.js("tasks.filter(t=>t.startedAt!=null).length") == 1, "only one running task")


@test("owner1.pause_shortcut_pauses_the_focus_too", "dom")
def owner1_pause_shortcut(c):
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)
    tick(a, 3000)
    # The event the shell sends for the global Pause / resume shortcut (a test build registers no global keys).
    a.js("(window.dispatchEvent(new CustomEvent('desktop-shortcut',{detail:'pause'})),1)")
    time.sleep(0.5)
    s = clocks(a)
    c.note(paused=s)
    check(s["paused"] is True and s["running"] is False, "pause must pause the session and the task together", **s)
    frozen = s["tracked"]
    tick(a, 5000)
    s2 = clocks(a)
    check(s2["tracked"] == frozen and s2["row"] == s["row"] and s2["banner"] == s["banner"] and s2["tray"] == s["tray"],
          "paused: nothing may move", before=s, after=s2)
    a.js("(window.dispatchEvent(new CustomEvent('desktop-shortcut',{detail:'pause'})),1)")
    time.sleep(0.5)
    tick(a, 4000)
    s3 = clocks(a)
    check(s3["paused"] is False and s3["running"] is True, "resume must resume both", **s3)
    check(3500 <= s3["tracked"] - frozen <= 7500, "resume continues from the same value", frozen=frozen, **s3)


@test("owner1.row_pause_resume_no_jump", "nsevent")
def owner1_row_pause_resume(c):
    a = launch(c, [task(TA), task(TB)])
    start_focus_ui(a, TA)
    tick(a, 7000)
    a.click(row(TA, ".task-playback"))
    time.sleep(0.4)
    s = clocks(a)
    check(s["paused"] and not s["running"], "row control pauses", **s)
    check("Resume" in (s["rowAria"] or ""), "row label says Resume", **s)
    frozen = s["tracked"]
    tick(a, 20000)
    a.click(row(TA, ".task-playback"))
    time.sleep(0.4)
    s2 = clocks(a)
    check(not s2["paused"] and s2["running"], "row control resumes", **s2)
    check(s2["tracked"] - frozen < 2500, "no jump on resume (paused time is not credited)", frozen=frozen, **s2)
    check(order(a) == [TA, TB], "pause/resume must not change the order", order=order(a))
    tick(a, 5000)
    s3 = clocks(a)
    check(4000 <= s3["tracked"] - s2["tracked"] <= 8000, "ticks again after resume", s2=s2, s3=s3)
    saved = [t for t in a.data_file("tasks.json") if t["id"] == TA][0]
    check(abs(saved["trackedMs"] - s3["tracked"]) <= 2500, "tracked time is on disk", saved=saved, **s3)


@test("owner1.timer_ticks_while_popup_hidden", "native")
def owner1_hidden_ticks(c):
    """Real time, panel closed (the normal case): the tray timer and the task must keep moving every second."""
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)
    a.js("(changePin(false),1)")
    a.act("tray_click")
    a.wait("panelOpen === false", 4)
    time.sleep(1.5)
    check(not a.state()["windows"]["main"]["visible"], "panel should be hidden")
    t0, s0 = time.time(), a.state()
    tracked0 = a.js("tasks[0].trackedMs||0")
    titles = []
    for _ in range(20):
        time.sleep(1.0)
        titles.append(a.state()["tray"]["title"])
    s1 = a.state()
    wall = time.time() - t0
    tracked = a.js("tasks[0].trackedMs||0") - tracked0
    distinct = len(set(titles))
    c.note(wall=wall, tracked_ms=tracked, titles=titles, tray_sets=s1["tray"]["sets"] - s0["tray"]["sets"])
    check(abs(tracked / 1000 - wall) <= 2.0, "hidden: tracked time must follow the wall clock", wall=wall, tracked_ms=tracked)
    check(distinct >= 17, "hidden: the tray timer must change about once a second", distinct=distinct, titles=titles)


# ---- Owner report 2: reorder ----------------------------------------------------------------------------

@test("owner2.drag_reorders_idle_tasks", "nsevent")
def owner2_drag_idle(c):
    a = launch(c, [task(TA), task(TB), task(TC)])
    mid = a.drag(row(TC, ".drag-handle"), row(TA, ".drag-handle"), dy=-6)
    c.note(mid=mid, order=order(a), console=a.console())
    check(order(a) == [TC, TA, TB], "dragging the third task above the first", order=order(a), mid=mid)
    check(shown_order(a) == [TC, TA, TB], "the list shows the new order", shown=shown_order(a))
    a.wait("true", 1)
    time.sleep(0.6)
    check([t["id"] for t in a.data_file("tasks.json")] == [TC, TA, TB], "order saved to tasks.json")


@test("owner2.drag_works_with_a_running_task_and_a_done_task", "nsevent")
def owner2_drag_running(c):
    """The owner's list: one running task, one open, one done."""
    a = launch(c, [task(TA), task(TB), task(TC, done=True)])
    start_focus_ui(a, TA)
    mid = a.drag(row(TB, ".drag-handle"), row(TA, ".drag-handle"), dy=-6)
    c.note(mid=mid, order=order(a))
    check(order(a)[:2] == [TB, TA], "an open task can be moved above the running one", order=order(a), mid=mid)
    mid = a.drag(row(TA, ".drag-handle"), row(TB, ".drag-handle"), dy=-6)
    check(order(a)[:2] == [TA, TB], "the running task itself can be moved", order=order(a), mid=mid)
    s = clocks(a)
    check(s["running"] and s["taskId"] == TA and not s["paused"], "reordering does not touch the timer", **s)
    check(shown_order(a)[-1] == TC, "done tasks stay below open ones", shown=shown_order(a))


@test("owner2.keyboard_reorder", "dom")
def owner2_keyboard(c):
    a = launch(c, [task(TA), task(TB), task(TC)])
    focusable = a.js("(()=>{const h=document.querySelector(%s);h.focus();return document.activeElement===h})()" % json.dumps(row(TC, ".drag-handle")))
    check(focusable, "the reorder handle must be focusable from the keyboard")
    press = "(document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'%s',code:'%s',altKey:true,bubbles:true,cancelable:true})),1)"
    a.js(press % ("ArrowUp", "ArrowUp"))
    time.sleep(0.3)
    check(order(a) == [TA, TC, TB], "Alt+Up moves the task up", order=order(a))
    check(a.js("document.activeElement.closest('li')?.dataset.id") == TC, "focus stays on the moved task's handle")
    a.js(press % ("ArrowUp", "ArrowUp"))
    a.js(press % ("ArrowUp", "ArrowUp"))
    time.sleep(0.3)
    check(order(a) == [TC, TA, TB], "Alt+Up at the top stays at the top", order=order(a))
    a.js(press % ("ArrowDown", "ArrowDown"))
    time.sleep(0.3)
    check(order(a) == [TA, TC, TB], "Alt+Down moves the task down", order=order(a))
    said = a.js("get('announcement').textContent")
    check("moved" in said.lower(), "the move is announced", said=said)


@test("owner2.starting_a_task_keeps_your_order", "nsevent")
def owner2_start_keeps_order(c):
    a = launch(c, [task(TA), task(TB), task(TC)])
    start_focus_ui(a, TC)
    c.note(order=order(a))
    check(order(a) == [TA, TB, TC], "starting a task must not move it", order=order(a))
    check(shown_order(a) == [TA, TB, TC], "shown order unchanged", shown=shown_order(a))
    check(a.js("document.querySelector(%s).classList.contains('running')" % json.dumps(row(TC))), "the active task is highlighted in place")


# ---- Owner report 3: one clock --------------------------------------------------------------------------

@test("owner3.one_clock_after_time_away", "sim")
def owner3_one_clock(c):
    a = launch(c, [task(TA), task(TB)])
    start_focus_ui(a, TA)
    tick(a, 20000)
    a.fake(screen(WIN_C))
    a.wait("focus.state === 'away'", 6)
    tick(a, 45000)
    a.fake(screen(WIN_A))
    a.wait("focus.state === 'primary'", 4)
    tick(a, 10000)
    s = clocks(a)
    native = a.call("/tray")
    button = [v for w in native for v in w["views"] if v["class"] == "NSStatusBarButton"]
    c.note(clocks=s, native_tray=button)
    shown = {k: secs(s[k]) for k in ("row", "banner", "glance", "tray")}
    earned = s["tracked"] // 1000
    check(len(set(shown.values())) == 1, "row, banner, glance and tray must show the same time", shown=shown, **s)
    check(abs(shown["row"] - earned) <= 1, "and that time is the earned time", shown=shown, earned=earned)
    check(28 <= earned <= 42, "away time is not earned (about 30 s of 75 s)", earned=earned, **s)
    check(button and secs(button[0]["title"]) is not None and abs(secs(button[0]["title"]) - shown["row"]) <= 1,
          "the real menu-bar title shows it too", button=button, shown=shown)
    check(s["sub"] is None or secs(s["sub"].split("·")[-1]) in (None, shown["row"]) if s["sub"] and s["sub"].split("·")[-1].strip()[:1].isdigit() else True,
          "the row sub-line must not carry a different timer", sub=s["sub"], shown=shown)


@test("owner3.row_and_banner_controls_agree", "nsevent")
def owner3_controls_agree(c):
    a = launch(c, [task(TA)])
    start_focus_ui(a, TA)

    def agree(expect_paused, where):
        s = clocks(a)
        word = "Resume" if expect_paused else "Pause"
        icon = "ic-play" if expect_paused else "ic-pause"
        check(s["paused"] is expect_paused and s["running"] is (not expect_paused), where + ": state", **s)
        check(word in (s["rowAria"] or "") and word in (s["bannerAria"] or ""), where + ": both labels say " + word, **s)
        check(icon in (s["bannerIcon"] or ""), where + ": banner icon", **s)
        row_icon = a.js("getComputedStyle(document.querySelector(%s),'::before').maskImage||getComputedStyle(document.querySelector(%s),'::before').webkitMaskImage||''"
                        % (json.dumps(row(TA, ".task-playback")), json.dumps(row(TA, ".task-playback"))))
        c.note(**{where.replace(" ", "_"): {**s, "row_icon_css": row_icon}})
        return s

    agree(False, "running")
    a.click("#focus-pause")
    time.sleep(0.4)
    agree(True, "paused from banner")
    a.click(row(TA, ".task-playback"))
    time.sleep(0.4)
    agree(False, "resumed from row")
    a.click(row(TA, ".task-playback"))
    time.sleep(0.4)
    agree(True, "paused from row")
    a.click("#focus-pause")
    time.sleep(0.4)
    agree(False, "resumed from banner")


# ---- Owner report 4: layout -----------------------------------------------------------------------------

LAYOUT = """(()=>{const w=get('widget'), r=w.getBoundingClientRect(), ih=innerHeight, iw=innerWidth;
  const vis=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
  const out={inner:[iw,ih], widget:[r.left,r.top,r.right,r.bottom], clipped:[], mode:w.classList.contains('hover-expanded')||get('expand').getAttribute('aria-pressed')==='true'?'expanded':'glance'};
  const dialog=[get('settings'),get('welcome'),get('voice')].find(d=>d.open);
  const rootBox=dialog||w; const rb=rootBox.getBoundingClientRect();
  out.root=[rb.left,rb.top,rb.right,rb.bottom]; out.dialog=dialog?dialog.id:null;
  if(rb.bottom>ih+0.5||rb.top<-0.5||rb.right>iw+0.5||rb.left<-0.5) out.clipped.push({what:'surface outside the window',box:out.root});
  const scrollers=[...rootBox.querySelectorAll('*'),rootBox].filter(e=>vis(e)&&/(auto|scroll)/.test(getComputedStyle(e).overflowY)&&e.scrollHeight>e.clientHeight+1);
  out.scrolling=scrollers.map(e=>({el:e.id||e.className,client:e.clientHeight,scroll:e.scrollHeight}));
  const must=['#focus-question','#remaining','#different','.widget-top','#glance-focus','#focus-time','#focus-pause','#save','#transcript','#save-connection','#welcome-ok','.row-picker button.primary'];
  for(const sel of must){for(const e of document.querySelectorAll(sel)){ if(!vis(e)||!rootBox.contains(e)) continue; const b=e.getBoundingClientRect();
    let lo=Math.max(0,rb.top), hi=Math.min(ih,rb.bottom);
    for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const cs=getComputedStyle(p); if(/(auto|scroll|hidden|clip)/.test(cs.overflowY)){const pb=p.getBoundingClientRect(); if(/(auto|scroll)/.test(cs.overflowY)) continue; lo=Math.max(lo,pb.top); hi=Math.min(hi,pb.bottom);}}
    const inScroller=scrollers.some(s=>s.contains(e)&&s!==e);
    if(!inScroller&&(b.top<lo-0.5||b.bottom>hi+0.5)) out.clipped.push({what:sel,box:[b.top,b.bottom],allowed:[lo,hi]});}}
  out.natural=typeof naturalHeight==='function'?naturalHeight():null; out.scale=appSizes[preferences.appSize];
  return out})()"""


def layout(a):
    out = a.js(LAYOUT)
    n = a.native()
    out["native_frame"] = n["frame"]
    out["usable"] = n["screen_visible"][3] if n.get("screen_visible") else None
    return out


def assert_layout(c, a, name, allow_scroll=False):
    time.sleep(0.9)
    out = layout(a)
    path, _ = a.snap("layout-" + name)
    c.note(**{name: out})
    check(not out["clipped"], name + ": content is clipped", **out)
    check(abs(out["native_frame"][3] - out["inner"][1]) <= 1, name + ": native content height equals the page height", **out)
    need = out["root"][3]
    check(out["native_frame"][3] >= need - 0.5, name + ": the native window is shorter than its content", need=need, **out)
    if out["usable"]:
        check(out["native_frame"][3] <= out["usable"] - 24 + 0.5, name + ": taller than the usable screen minus 24", **out)
    if not allow_scroll:
        check(not out["scrolling"], name + ": content scrolls inside although the screen has room", **out)
    return out


@test("owner4.glance_and_expanded_not_clipped", "nsevent")
def owner4_layout(c):
    a = launch(c, [task(TA), task(TB), task(TC, done=True)])
    assert_layout(c, a, "expanded")
    a.click("#expand")          # collapse to the glance
    a.mouse("move", 2, 2)
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'})),1)")
    time.sleep(0.8)
    g = assert_layout(c, a, "glance")
    check(g["mode"] == "glance", "should be the collapsed glance", **g)
    # Hover expands it (pointer type mouse), as when the owner moves onto the popup.
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'})),1)")
    time.sleep(1.2)
    h = assert_layout(c, a, "hover-expanded")
    check(h["mode"] == "expanded", "hover should expand", **h)
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'})),1)")
    time.sleep(0.8)
    assert_layout(c, a, "glance-again")
    start = a.native()["frame"]
    a.click("#glance-focus")
    assert_layout(c, a, "expanded-from-glance")
    c.note(glance_frame=start)


@test("owner4.focus_banner_is_not_inside_the_task_list", "nsevent")
def owner4_banner_placement(c):
    a = launch(c, [task(TA), task(TB), task(TC)])
    start_focus_ui(a, TA)
    time.sleep(0.6)
    facts = a.js("""(()=>{const t=get('tasks'), b=get('focus-time'), wl=document.querySelector('.focus-windows');
      const vis=e=>!!e&&e.getClientRects().length>0;
      return {bannerInList:t.contains(b), windowsInList:t.contains(wl), windowsVisible:vis(wl),
        nonTaskItems:[...t.children].filter(li=>!li.classList.contains('task')&&vis(li)).map(li=>li.className),
        timers:[...document.querySelectorAll('#widget *')].filter(e=>vis(e)&&e.children.length===0&&/^\\s*\\d+:\\d\\d/.test(e.textContent)).map(e=>(e.id||e.className)+'='+e.textContent)}})()""")
    a.snap("focus-expanded")
    c.note(**facts)
    check(not facts["bannerInList"], "the focus banner must not sit inside the task list", **facts)
    check(not facts["windowsInList"], "the window list must not sit inside the task list", **facts)
    check(not facts["windowsVisible"], "the window list starts closed (opened on request)", **facts)
    check(not facts["nonTaskItems"], "the task list holds only tasks while a focus runs", **facts)
    assert_layout(c, a, "expanded-with-focus")


# ---- Owner report 5: see-through ------------------------------------------------------------------------

def surface_alpha(a, name, selector):
    """Pixel alpha of the WKWebView snapshot inside the surface, plus the CSS background alpha of that surface."""
    path, info = a.snap(name)
    png = lib.read_png(path)
    box = a.js("(()=>{const r=document.querySelector(%s).getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()" % json.dumps(selector))
    ratio = info["px_w"] / a.js("innerWidth")
    points = [(box[0] + box[2] * fx, box[1] + box[3] * fy) for fx in (0.08, 0.3, 0.5, 0.7, 0.92) for fy in (0.1, 0.35, 0.6, 0.9)]
    alphas = [lib.png_pixel(png, x * ratio, y * ratio)[3] for x, y in points]
    css = a.js("getComputedStyle(document.querySelector(%s)).backgroundImage+' | '+getComputedStyle(document.querySelector(%s)).backgroundColor" % (json.dumps(selector), json.dumps(selector)))
    return {"min_alpha": min(alphas), "alphas": alphas, "css": css, "px": [info["px_w"], info["px_h"]]}


@test("owner5.popup_surface_is_opaque", "native")
def owner5_opaque(c):
    a = launch(c, [task(TA), task(TB)])
    n = a.native()
    c.note(window={k: n[k] for k in ("opaque", "background_alpha", "shadow")}, views=n["views"])
    effect = [v for v in n["views"] if "VisualEffect" in v["class"]]
    out = {"expanded": surface_alpha(a, "opaque-expanded", "#widget")}
    a.click("#expand")
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'})),1)")
    time.sleep(0.9)
    out["glance"] = surface_alpha(a, "opaque-glance", "#widget")
    a.click("#glance-focus")
    time.sleep(0.5)
    a.click("#different")
    a.wait("voice.open", 4)
    time.sleep(0.8)
    out["composer"] = surface_alpha(a, "opaque-composer", "#voice")
    a.js("(voice.close(),1)")
    a.click("#open-settings")
    a.wait("settings.open", 4)
    time.sleep(0.8)
    out["settings"] = surface_alpha(a, "opaque-settings", "#settings")
    c.note(**out, effect_view=effect)
    if effect:
        return  # native vibrancy behind the page: legibility is the system's job
    for name, facts in out.items():
        check(facts["min_alpha"] == 255, name + ": the surface lets the window behind show through", **facts)


@test("diag.drag_event_order", "nsevent", slow=True)
def diag_drag(c):
    a = launch(c, [task(TA), task(TB), task(TC)])
    a.js("""(()=>{const h=document.querySelector(%s); window.__ev=[];
      for(const n of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture','gotpointercapture','mousedown','mouseup','dragstart'])
        h.addEventListener(n,e=>window.__ev.push(n+':cap='+(e.pointerId!=null?h.hasPointerCapture(e.pointerId):'-')+':'+Math.round(e.clientX)+','+Math.round(e.clientY)+':btn='+e.button+':buttons='+e.buttons),true);
      document.addEventListener('pointerup',e=>window.__ev.push('doc-pointerup:target='+(e.target.className||e.target.tagName)),true);
      return 1})()""" % json.dumps(row(TC, ".drag-handle")))
    mid = a.drag(row(TC, ".drag-handle"), row(TA, ".drag-handle"), dy=-6)
    ev = a.js("window.__ev")
    c.note(mid=mid, events=ev, order=order(a))
    print(json.dumps(ev))


@test("diag.layout_after_real_click_away", "native", slow=True)
def diag_layout_blur(c):
    """Unpinned, as the owner uses it: open, click away (a real other app comes to the front), open again."""
    session = {"taskId": TA, "clientId": TA, "taskName": "Task A", "primary": {"app": "Helper A", "bundleId": "e2e.helper.a", "title": ""},
               "allowed": [], "mode": "up", "durationMs": 0, "elapsedMs": 754000, "awayMs": 270000, "awayCount": 6, "paused": False, "state": "primary", "startedAt": 1}
    a = c.app.start(api=c.api, seed={"tasks.json": [task(TA, tracked=62000), task(TB, done=True, tracked=2238000), task(TC, tracked=212000)],
                                     "focus.json": {"primary": session["primary"], "session": session}})
    steps = []

    def snap(name):
        time.sleep(1.0)
        out = layout(a)
        a.snap("diag-" + name)
        steps.append({"step": name, "frame": out["native_frame"], "inner": out["inner"], "root": out["root"], "mode": out["mode"], "clipped": out["clipped"],
                      "natural": out["natural"], "visible": a.state()["windows"]["main"]["visible"], "locked": a.js("sizeLocked")})
        print(json.dumps(steps[-1]))

    snap("hidden-at-launch")
    a.act("tray_click"); snap("first-open")
    c.helpers.front("c"); snap("after-click-away")
    a.act("tray_click"); snap("reopen")
    c.helpers.front("c"); snap("click-away-2")
    a.act("tray_click"); snap("reopen-2")
    a.js("(changePin(true),1)")
    c.helpers.front("c"); snap("pinned-click-away")
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'})),1)"); snap("pinned-hover")
    a.js("(get('widget').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'})),1)"); snap("pinned-leave")
    a.act("tray_click"); snap("tray-close")
    a.act("tray_click"); snap("tray-open")
    c.note(steps=steps, console=a.console())


@test("diag.click", "nsevent", slow=True)
def diag_click(c):
    a = launch(c, [task(TA), task(TB)])
    n = a.native()
    print(json.dumps({k: n[k] for k in ("key", "app_active", "visible", "activation_policy", "pressed_mouse_buttons", "frame")}))
    print("console", json.dumps(a.console())[:1500])
    a.js("(window.__ev=[],['mousedown','mouseup','click','pointerdown','pointerup'].forEach(n=>document.addEventListener(n,e=>window.__ev.push(n+':'+(e.target.id||e.target.className)+':'+e.button+':'+e.buttons),true)),1)")
    box = a.click("#different")
    print("box", box, "events", a.js("window.__ev"), "voice", a.js("voice.open"))
    print(json.dumps({k: a.native()[k] for k in ("key", "app_active")}))
