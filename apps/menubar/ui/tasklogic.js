// Pure task logic for the focus panel: no DOM, no Tauri. Loaded as a classic script in the
// webview (globals on `NiyyahTasks`) and with require() in `node --test` (ui/tests).
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NiyyahTasks = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEADLINE_SOON_MS = 3 * 60 * 60 * 1000;
  const BROWSERS = ['chrome', 'safari'];

  // Only plain http(s) links without credentials. Returns the normalised href, or '' if refused.
  // The Rust shell checks again before opening (core/src/link.rs).
  function webLink(value) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password) return url.href;
    } catch (_) { /* not a URL */ }
    return '';
  }

  // m:ss, or h:mm:ss from an hour on.
  function formatStamp(trackedMs) {
    const seconds = Math.floor((Number.isFinite(trackedMs) ? Math.max(0, trackedMs) : 0) / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const minuteStamp = hours ? `${hours}:${String(minutes).padStart(2, '0')}` : String(minutes);
    return `${minuteStamp}:${String(seconds % 60).padStart(2, '0')}`;
  }

  // Time to add to the running task between two clock samples. On desktop the clock is the awake
  // clock (sleep and display-off excluded), so any positive delta counts. In a plain browser the
  // clock is Date.now(), so a gap over 2.5 s means the tab was throttled or the machine slept.
  function creditDelta(previousMs, currentMs, desktop) {
    if (!Number.isFinite(previousMs) || !Number.isFinite(currentMs)) return 0;
    const delta = currentMs - previousMs;
    if (delta <= 0 || (!desktop && delta > 2500)) return 0;
    return delta;
  }

  // Tracked time for a task as of two samples; returns the updated total.
  function addTracked(task, previousMs, currentMs, desktop) {
    return (task.trackedMs ?? 0) + creditDelta(previousMs, currentMs, desktop);
  }

  function isDueSoon(task, now) {
    if (!task || task.done || !Number.isFinite(task.deadlineAt)) return false;
    const remaining = task.deadlineAt - now;
    return remaining >= 0 && remaining <= DEADLINE_SOON_MS;
  }

  // Move the open task `fromId` next to the open task `toId`: before it, or after it when `after` is true.
  // Any open task can move, the running one too. Done tasks and unknown ids never move, and are never a
  // target. Returns the same array when nothing changes.
  // Today's Small Domino stays first: it never moves, and nothing is placed above it.
  function moveTask(tasks, fromId, toId, after, today) {
    const from = tasks.findIndex(task => task.id === fromId);
    const to = tasks.findIndex(task => task.id === toId);
    if (from < 0 || to < 0 || from === to || tasks[from].done || tasks[to].done) return tasks;
    const day = today ?? localDay(Date.now());
    if (isDomino(tasks[from], day)) return tasks;
    if (isDomino(tasks[to], day)) after = true;
    const next = tasks.slice();
    const [item] = next.splice(from, 1);
    next.splice(next.findIndex(task => task.id === toId) + (after ? 1 : 0), 0, item);
    return next.every((task, index) => task === tasks[index]) ? tasks : next;
  }

  // Move an open task one place up (-1) or down (+1) among the open tasks. Same array at the edge.
  function moveBy(tasks, id, delta, today) {
    const open = tasks.filter(task => !task.done);
    const at = open.findIndex(task => task.id === id);
    const target = open[at + (delta < 0 ? -1 : 1)];
    if (at < 0 || !target) return tasks;
    return moveTask(tasks, id, target.id, delta > 0, today);
  }

  // The rows the popup lists: every open task in the owner's order, then done tasks up to `limit` rows in all.
  function visibleTasks(tasks, limit) {
    const open = tasks.filter(task => !task.done);
    const done = tasks.filter(task => task.done);
    return open.concat(done.slice(0, Math.max(0, (limit ?? 5) - open.length)));
  }

  // Which task the previous/next shortcut selects. `order` is the open tasks in cycle order.
  function cycleTarget(order, currentIndex, direction) {
    if (!order.length) return -1;
    if (currentIndex < 0) return direction > 0 ? 0 : order.length - 1;
    return (currentIndex + direction + order.length) % order.length;
  }

  // Split dictated/pasted bulk text into task names; single mode keeps one name.
  function namesFrom(text, single) {
    return (single ? [text] : text.split(/\n+/)).map(line => line.trim()).filter(Boolean);
  }

  // The Niyyah side of a new task: text, stream, optional products and, with `task`, its extras (link, exact
  // deadline, tracked time, running timer; core/src/payload.rs maps them to the wire). No lane. The focus
  // window, the app, allowed windows, the focus session and the Small Domino pin stay on the Mac.
  function captureFor(name, stream, products, clientId, task, now) {
    const capture = { text: name, stream, products: [...new Set(products ?? [])], client_id: clientId || null };
    return task ? { ...capture, ...taskExtras(task, now ?? Date.now()) } : capture;
  }

  // A task's extras in the shell's units (epoch ms). A running timer is sent as "banked so far, running since
  // now": Niyyah computes elapsed = tracked + (now - timer_started_at), so the web clock picks up where this one is.
  function taskExtras(task, now) {
    const link = webLink(task.link ?? '');
    const running = task.startedAt != null && !task.done;
    return {
      link: link || null,
      deadline_at_ms: Number.isFinite(task.deadlineAt) && task.deadlineAt >= 0 ? task.deadlineAt : null,
      tracked_ms: Math.max(0, Math.floor(Number.isFinite(task.trackedMs) ? task.trackedMs : 0)),
      timer_started_at_ms: running ? now : null,
      done: Boolean(task.done),
    };
  }

  // ---- Two-way sync with Niyyah (docs/capture-api.md). ------------------------------------------------------
  // `task.sync` is the last state Niyyah was told (or told us): name, done, link, deadline, running. A change
  // is sent when the task differs from it. Tracked time alone never triggers one (it moves every second);
  // it goes out with every start, stop, pause and done, which is when the web clock needs it.
  function syncView(task) {
    return {
      name: task.name, done: Boolean(task.done), link: webLink(task.link ?? '') || null,
      deadlineAt: Number.isFinite(task.deadlineAt) && task.deadlineAt >= 0 ? task.deadlineAt : null, running: task.startedAt != null && !task.done,
    };
  }

  // The change to send for `task` since `previous` (its last synced view), or null. Never a window, an app or
  // a focus session: the shell's change type has no field for them either (core/src/sync.rs).
  function changeFor(previous, task, now) {
    if (!previous) return null;
    const view = syncView(task);
    const change = {};
    if (view.name !== previous.name && String(view.name ?? '').trim()) change.text = view.name;
    if (view.done !== previous.done) change.done = view.done;
    if (view.link !== (previous.link ?? null)) change.link = view.link;
    if (view.deadlineAt !== (previous.deadlineAt ?? null)) change.deadline_at_ms = view.deadlineAt;
    if (view.running !== Boolean(previous.running) || view.done !== previous.done) {
      const extras = taskExtras(task, now);
      change.tracked_ms = extras.tracked_ms;
      change.timer_started_at_ms = extras.timer_started_at_ms;
    }
    return Object.keys(change).length ? change : null;
  }

  function parseInstant(value) {
    if (typeof value !== 'string' || !value) return null;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }

  // Merge `GET /capture/tasks` into the local list. Rules:
  //   - a task with a change still on its way (`skip`: queued here, or edited since the pull began) is left alone;
  //   - name, link and deadline follow Niyyah; done and tracked time too, unless the task's timer is running
  //     here or it holds the focus (an actively ticking local clock is never clobbered);
  //   - Niyyah says a timer runs that is stopped here: this Mac owns the timer, so it is stopped there (a fix);
  //   - an open Niyyah task this Mac filed but no longer lists (a reset task file) comes back, at the end of the
  //     open tasks; a done one is not brought back; a local task Niyyah does not list is never removed.
  // Returns {tasks, changed, fixes: [{id, change}]}; `tasks` is the same array when nothing changed.
  function mergeRemote(tasks, remote, options) {
    const skip = options?.skip ?? new Set();
    const focusId = options?.focusId ?? null;
    const now = options?.now ?? Date.now();
    const fixes = [];
    let changed = false;
    const byId = new Map(tasks.map(task => [task.id, task]));
    const replaced = new Map();
    const added = [];
    for (const r of Array.isArray(remote) ? remote : []) {
      const id = r?.client_id;
      if (typeof id !== 'string' || !id || skip.has(id)) continue;
      const local = byId.get(id);
      const remoteRunningSince = parseInstant(r.timer_started_at);
      const remoteMs = Math.max(0, (Number(r.tracked_seconds) || 0) * 1000 + (remoteRunningSince != null ? Math.max(0, now - remoteRunningSince) : 0));
      if (!local) {
        if (r.done || (r.status && r.status !== 'open') || !String(r.text ?? '').trim() || replaced.has(id)) continue;
        const task = { id, name: r.text, done: false, deadlineAt: parseInstant(r.deadline_at), link: webLink(r.link ?? '') || null,
          trackedMs: remoteMs, filed: true };
        task.sync = syncView(task);
        added.push(task);
        replaced.set(id, task);
        if (remoteRunningSince != null) fixes.push({ id, change: { tracked_ms: remoteMs, timer_started_at_ms: null } });
        continue;
      }
      const next = { ...local, filed: true };
      if (String(r.text ?? '').trim()) next.name = r.text;
      next.link = webLink(r.link ?? '') || null;
      next.deadlineAt = parseInstant(r.deadline_at);
      const ticking = local.startedAt != null || local.id === focusId;
      if (!ticking) {
        next.done = Boolean(r.done);
        if (remoteRunningSince != null) {
          fixes.push({ id, change: { tracked_ms: Math.max(0, Math.floor(local.trackedMs ?? 0)), timer_started_at_ms: null } });
        } else if (Math.abs(remoteMs - (local.trackedMs ?? 0)) >= 1000) {
          next.trackedMs = remoteMs;
        }
      }
      next.sync = syncView(next);
      const same = ['name', 'link', 'deadlineAt', 'done', 'trackedMs', 'filed'].every(key => (next[key] ?? null) === (local[key] ?? null))
        && JSON.stringify(next.sync) === JSON.stringify(local.sync ?? null);
      if (same) continue;
      replaced.set(id, next);
      changed = true;
    }
    if (!replaced.size) return { tasks, changed: false, fixes };
    let merged = tasks.map(task => replaced.get(task.id) ?? task);
    // Keep the rule that done tasks sit below the open ones: a task finished on the web moves down, a reopened
    // one goes to the end of the open tasks; new ones join there too.
    const open = merged.filter(task => !task.done);
    const done = merged.filter(task => task.done);
    const reopened = open.filter(task => byId.get(task.id)?.done);
    merged = open.filter(task => !reopened.includes(task)).concat(reopened, added, done);
    return { tasks: merged, changed: changed || added.length > 0, fixes };
  }

  // ---- Stay on track: the schedule block now and next, and today's Small Domino. ---------------------------
  // `blocks` are today's schedule rows from /capture/options ({block, start, end, what, stream}); `start` and
  // `end` are "HH:MM" (a prayer name such as "fajr" cannot be placed on the clock and is skipped). A block that
  // ends at or before it starts runs past midnight.
  function clockMinutes(value) {
    const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? '').trim());
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  }

  function scheduleNow(blocks, minutesNow) {
    const rows = (Array.isArray(blocks) ? blocks : []).map(b => {
      const start = clockMinutes(b?.start);
      let end = clockMinutes(b?.end);
      if (start == null || end == null) return null;
      if (end <= start) end += 1440;
      return { block: String(b.block ?? '').trim(), what: String(b.what ?? '').trim(), stream: String(b.stream ?? '').trim(), start, end };
    }).filter(Boolean);
    const t = ((Math.floor(minutesNow) % 1440) + 1440) % 1440;
    let now = null;
    for (const row of rows) {
      for (const at of [t, t + 1440]) {
        if (at >= row.start && at < row.end && (!now || row.start > now.row.start)) now = { row, left: row.end - at };
      }
    }
    let next = null;
    for (const row of rows) {
      if (now && row === now.row) continue;
      const wait = ((row.start - t) % 1440 + 1440) % 1440;
      if (wait === 0 || wait > 720) continue; // only what starts in the next 12 hours
      if (!next || wait < next.in) next = { row, in: wait };
    }
    const pick = (row, extra) => ({ block: row.block, what: row.what, stream: row.stream, ...extra });
    return { now: now ? pick(now.row, { left: now.left }) : null, next: next ? pick(next.row, { in: next.in }) : null };
  }

  function minutesLabel(minutes) {
    const m = Math.max(0, Math.round(minutes));
    return m < 60 ? m + 'm' : Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  }

  // The strip's two lines: "NOW · OT — Deep work · 42m left" and "NEXT · DW — Admin · in 1h 05m". Empty when
  // nothing matches.
  function scheduleLines(state) {
    const name = row => [row.block, row.what].filter(Boolean).join(' — ') || 'Block';
    return {
      now: state?.now ? 'NOW · ' + name(state.now) + ' · ' + minutesLabel(state.now.left) + ' left' : '',
      next: state?.next ? 'NEXT · ' + name(state.next) + ' · in ' + minutesLabel(state.next.in) : '',
    };
  }

  // The local calendar day, "2026-12-11". The Small Domino is a pin for one day.
  function localDay(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function isDomino(task, today) {
    return Boolean(task) && !task.done && task.domino === today;
  }

  function dominoOf(tasks, today) {
    return tasks.find(task => isDomino(task, today));
  }

  // Star `id` as today's Small Domino (the ONE thing): it moves to the top and any other star goes. Starring it
  // again takes the star off. Done tasks cannot be starred. Local only: the pin is never sent to Niyyah.
  function pinDomino(tasks, id, today) {
    const target = tasks.find(task => task.id === id);
    if (!target || target.done) return tasks;
    const unpin = isDomino(target, today);
    const strip = task => {
      if (task.domino == null) return task;
      const { domino, ...rest } = task;
      return rest;
    };
    const others = tasks.filter(task => task !== target).map(strip);
    return unpin ? tasks.map(strip) : [{ ...target, domino: today }, ...others];
  }

  // Stream picker: choosing a stream shows that stream's products as an optional multi-pick. Nothing is
  // preselected beyond the stream; products survive a change of stream only if the new stream has them.
  function pickStream(streams, value, products) {
    const stream = streams.find(item => item.value === value) ?? streams[0];
    if (!stream) return { stream: null, products: [], available: [] };
    const keep = (products ?? []).filter(slug => stream.products.some(item => item.slug === slug));
    return { stream: stream.value, products: keep, available: stream.products };
  }

  // ---- Focus session: ONE task, ONE primary window, optional allowed (secondary) windows. -------------
  // session = {taskId, clientId, taskName, primary: {app, bundleId, title}, allowed: [{...}], mode: 'up'|'down',
  //            durationMs, elapsedMs (earned), awayMs, awayCount, paused,
  //            state: 'primary'|'allowed'|'away'|'lost', startedAt}
  // Window names (app, title) live in the session and its local files only. They never go into a capture.

  const sameWindow = (a, b) => Boolean(a && b) && a.bundleId === b.bundleId && (a.title || '') === (b.title || '');
  const windowKey = w => w.bundleId + '\u0000' + (w.title || '');
  const plainWindow = w => ({ app: w.app, bundleId: w.bundleId, title: w.title || '' });

  function newSession(task, primary, allowed, mode, minutes, now) {
    return {
      taskId: task.id, clientId: task.id, taskName: task.name,
      primary: plainWindow(primary),
      allowed: allowed.filter(w => !sameWindow(w, primary)).map(plainWindow),
      mode: mode === 'down' ? 'down' : 'up',
      durationMs: mode === 'down' ? Math.max(1, Math.round(minutes)) * 60000 : 0,
      elapsedMs: 0, awayMs: 0, awayCount: 0, paused: false, state: 'primary', startedAt: now,
    };
  }

  const isNudge = state => state === 'away' || state === 'lost';

  // Add `delta` awake ms to a session. `elapsedMs` is EARNED time: on the primary or an allowed window, not
  // paused. Time on any other window goes to `awayMs` instead. A paused session does not move.
  function focusTick(session, delta) {
    if (!(delta > 0) || session.paused) return session;
    return isNudge(session.state)
      ? {...session, awayMs: session.awayMs + delta}
      : {...session, elapsedMs: session.elapsedMs + delta};
  }

  // THE clock. One delta of awake time is applied once, to the running task and to its session together, so
  // the two can never drift apart: the task earns exactly what the session earns. `session` is the focus
  // session of that task, or null for a task that is timed without a focus.
  function creditTick(trackedMs, session, delta) {
    const tracked = Number.isFinite(trackedMs) ? trackedMs : 0;
    if (!(delta > 0)) return {trackedMs: tracked, session};
    if (!session) return {trackedMs: tracked + delta, session};
    const next = focusTick(session, delta);
    return {trackedMs: tracked + (next.elapsedMs - session.elapsedMs), session: next};
  }

  // What every surface shows for a task (row, banner, glance, menu bar): the earned time, or in countdown
  // mode the time left, which is always labelled "left". There is no other timer.
  function clockShown(trackedMs, session) {
    if (session && session.mode === 'down') return {ms: Math.max(0, session.durationMs - session.elapsedMs), left: true};
    return {ms: Number.isFinite(trackedMs) ? Math.max(0, trackedMs) : 0, left: false};
  }

  function clockLabel(trackedMs, session) {
    const shown = clockShown(trackedMs, session);
    return formatStamp(shown.ms) + (shown.left ? ' left' : '');
  }

  // The one play/pause control of a task row (the banner button mirrors it for the focused task).
  //   pause  : the task is running (with or without a focus)
  //   resume : this task's focus is paused
  //   switch : another task holds the focus; this row offers to move it here
  //   start  : nothing is focused; this row opens the focus picker
  function controlFor(task, session) {
    if (session && session.taskId === task.id) {
      return session.paused ? {action: 'resume', icon: 'play', label: 'Resume focus'} : {action: 'pause', icon: 'pause', label: 'Pause focus'};
    }
    if (task.startedAt != null) return {action: 'pause', icon: 'pause', label: 'Pause timer'};
    if (session) return {action: 'switch', icon: 'play', label: 'Switch focus to this task'};
    return {action: 'start', icon: 'play', label: 'Focus on this task'};
  }

  // Make loaded state consistent (an older build could save a session whose task was not running, or two
  // running tasks). Rules: at most one running task; a session belongs to an open task; a session that is not
  // paused has its task running; a paused session has nothing running. Returns {tasks, session, dropped}.
  function normalize(tasks, session) {
    let live = session && session.primary ? session : null;
    const owner = live ? tasks.find(task => task.id === live.taskId && !task.done) : null;
    const dropped = live && !owner ? live : null;
    if (!owner) live = null;
    let running = live ? (live.paused ? null : owner) : tasks.find(task => task.startedAt != null && !task.done);
    const next = tasks.map(task => {
      if (task === running) return task.startedAt != null ? task : {...task, startedAt: Date.now()};
      if (task.startedAt == null) return task;
      const {startedAt, ...rest} = task;
      return rest;
    });
    return {tasks: next, session: live, dropped};
  }

  function focusState(session, state) {
    if (session.state === state) return session;
    return { ...session, state, awayCount: session.awayCount + (isNudge(state) ? 1 : 0) };
  }

  function focusPause(session, paused) {
    return session.paused === paused ? session : { ...session, paused };
  }

  // Does the task's own timer earn time right now? Only on the primary or an allowed window, and not paused.
  function taskEarns(session) {
    return !session || (!session.paused && !isNudge(session.state));
  }

  // One click: make `target` the primary window. The old primary becomes an allowed window, so you can go
  // back and forth without the nudge firing.
  function setPrimary(session, target) {
    if (sameWindow(session.primary, target)) return session;
    const allowed = [session.primary, ...session.allowed].filter(w => !sameWindow(w, target));
    return { ...session, primary: plainWindow(target), allowed, state: 'primary' };
  }

  // Add or remove an allowed window. The primary is never in the allowed list.
  function toggleAllowed(session, target) {
    if (sameWindow(session.primary, target)) return session;
    const has = session.allowed.some(w => sameWindow(w, target));
    return { ...session, allowed: has ? session.allowed.filter(w => !sameWindow(w, target)) : [...session.allowed, plainWindow(target)] };
  }

  function focusFinished(session) {
    return session.mode === 'down' && session.elapsedMs >= session.durationMs;
  }

  // Rows for the window list in the popup: the session's windows first (primary, then allowed), then every
  // other open window. `listed` is what the shell reports as open; a session window that is not listed is
  // shown as closed.
  function windowRows(session, reported) {
    // The shell reports `bundle_id`; sessions use `bundleId`.
    const listed = reported.map(w => ({ app: w.app, bundleId: w.bundle_id ?? w.bundleId, title: w.title || '' }));
    const open = new Set(listed.map(windowKey));
    const rows = [{ ...session.primary, kind: 'primary', closed: !open.has(windowKey(session.primary)) }];
    for (const w of session.allowed) rows.push({ ...w, kind: 'allowed', closed: !open.has(windowKey(w)) });
    for (const w of listed) {
      if (!sameWindow(w, session.primary) && !session.allowed.some(a => sameWindow(a, w))) {
        rows.push({ ...w, kind: 'other', closed: false });
      }
    }
    return rows;
  }

  // The choices made when starting a focus (in the composer or on a task row): which listed window is
  // primary, which others are allowed, the timer. `windows` is the shell's list ({app, bundle_id, title}).
  // Returns null when nothing valid was chosen; the primary is never also an allowed window.
  function readFocusOptions(windows, primaryIndex, allowedIndexes, mode, minutes) {
    const pick = index => (Number.isInteger(index) && index >= 0 && index < windows.length
      ? { app: windows[index].app, bundleId: windows[index].bundle_id ?? windows[index].bundleId, title: windows[index].title || '' } : null);
    const primary = pick(primaryIndex);
    if (!primary) return null;
    const allowed = [...new Set(allowedIndexes)].filter(index => index !== primaryIndex).map(pick).filter(Boolean);
    const down = mode === 'down';
    const length = Math.min(240, Math.max(1, Math.round(Number(minutes)) || 25));
    return { primary, allowed, mode: down ? 'down' : 'up', minutes: down ? length : 0 };
  }

  // How a focus state looks in the tray icon and the popup. Mirrors core/src/focus.rs `presentation`
  // (both are tested): calm on the primary, a soft tint on an allowed window, a blink plus popup shake
  // for a window outside the set; Reduce Motion turns the blink into a steady highlight and drops the shake.
  function presentFor(state, reduceMotion) {
    if (state === 'allowed') return { tray: 'tint', shake: false };
    if (isNudge(state)) return { tray: reduceMotion ? 'steady' : 'blink', shake: !reduceMotion };
    return { tray: 'off', shake: false };
  }

  // One line of the local session log. `duration_ms` is the earned time of the session, `away_ms` the time
  // spent off its windows. `app` and `window` are for the local display only.
  function focusRecord(session, endedAt) {
    return {
      task_id: session.taskId, client_id: session.clientId, task: session.taskName,
      app: session.primary.app, window: session.primary.title || null, allowed_count: session.allowed.length,
      mode: session.mode, started_at: session.startedAt, ended_at: endedAt,
      duration_ms: Math.min(session.elapsedMs, session.mode === 'down' ? session.durationMs : Infinity),
      away_ms: session.awayMs, away_count: session.awayCount, completed: focusFinished(session),
    };
  }

  // The part of a session record that may ever leave the Mac: no window names. (Timer sync sends only a
  // task's tracked time and timer start, never a session record.)
  function syncable(record) {
    const { app, window, ...rest } = record;
    return rest;
  }

  // Menu-bar text: only the clock of the task being timed (digits and colons). Never a window title or task
  // text. `task` is the focused or running task, or null.
  function trayTitle(task, session) {
    return task ? formatStamp(clockShown(task.trackedMs, session).ms) : '';
  }

  // Where new tasks go: at the top, but under today's Small Domino, which stays first.
  function insertAt(tasks, today) {
    return isDomino(tasks[0], today) ? 1 : 0;
  }

  return {
    insertAt,
    pickStream, newSession, focusTick, focusState, focusPause, taskEarns, setPrimary, toggleAllowed, windowRows,
    presentFor, readFocusOptions, syncable, sameWindow, windowKey, focusFinished, focusRecord, trayTitle,
    creditTick, clockShown, clockLabel, controlFor, normalize, moveBy, visibleTasks,
    DEADLINE_SOON_MS, BROWSERS, webLink, formatStamp, creditDelta, addTracked, isDueSoon, moveTask,
    cycleTarget, namesFrom, captureFor, taskExtras, syncView, changeFor, mergeRemote, parseInstant,
    clockMinutes, scheduleNow, scheduleLines, minutesLabel, localDay, isDomino, dominoOf, pinDomino,
  };
});
