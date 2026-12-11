const desktop = window.__TAURI__?.core;
const {webLink, formatStamp, creditDelta, isDueSoon, moveTask, moveBy, visibleTasks, cycleTarget, namesFrom, captureFor,
  newSession, focusState, focusPause, setPrimary, toggleAllowed, windowRows, presentFor, readFocusOptions,
  focusFinished, focusRecord, trayTitle, creditTick, clockShown, clockLabel, controlFor, normalize,
  syncView, changeFor, mergeRemote, insertAt, scheduleNow, scheduleLines, localDay, isDomino, dominoOf, pinDomino} = window.NiyyahTasks;
function native(command, args) {
  return desktop?.invoke(command, args).catch(error => console.warn(command, error));
}
if (desktop) document.documentElement.classList.add('desktop');

'use strict';
const get = id => document.getElementById(id);
const preferencesKey = 'niyyah-focus-reminders';
const appSizes = {compact: 0.8, small: 0.9, standard: 1};
const preferences = {minutes: 5, shake: true, focusSwitch: true, appSize: 'standard'};
const appSizeMigratedKey = 'niyyah-app-size-100-migrated';
try {
  const stored = JSON.parse(localStorage.getItem(preferencesKey));
  if (Object.hasOwn(appSizes, stored?.appSize)) preferences.appSize = stored.appSize;
  if ([0, 1, 3, 5, 10, 15, 30, 60].includes(stored?.minutes)) preferences.minutes = stored.minutes;
  if (typeof stored?.shake === 'boolean') preferences.shake = stored.shake;
  if (typeof stored?.focusSwitch === 'boolean') preferences.focusSwitch = stored.focusSwitch;
  // The default size is 100%. A Compact stored by the old default becomes Standard, once: the flag keeps a
  // later, deliberate Compact.
  if (!localStorage.getItem(appSizeMigratedKey)) {
    if (preferences.appSize === 'compact') {
      preferences.appSize = 'standard';
      localStorage.setItem(preferencesKey, JSON.stringify({...stored, appSize: 'standard'}));
    }
    localStorage.setItem(appSizeMigratedKey, '1');
  }
} catch {}
const interval = () => preferences.minutes * 60000;
const storageKey = 'niyyah-focus-task-list';
const browserKey = 'niyyah-focus-work-browser';
const macDesktop = desktop && /Mac/.test(navigator.platform);
let workBrowser;
const alwaysOnTopKey = 'niyyah-focus-always-on-top';
let tasks = [];
let taskStoreReady = !desktop;
let savingTasks = false;
let pendingTasks;
try {
  const saved = localStorage.getItem(storageKey);
  if (saved) {
    const storedTasks = JSON.parse(saved);
    if (Array.isArray(storedTasks)) tasks = storedTasks;
  }
} catch {}
try { workBrowser = localStorage.getItem(browserKey); } catch {}
let next = Date.now() + interval();
let pinned = false; // menu-bar popup: closes when you click elsewhere unless pinned
try { pinned = localStorage.getItem(alwaysOnTopKey) === 'true'; } catch {}
let recognition;
let captureCurrent = false;
let editingTask;
let menuTask;
let menuTrigger;
let shortcutOrder;
let clockSample; // {millis: awake clock, at: performance.now()} at the last sample
const shortcutDefinitions = {
  previous: {label: 'Previous task', detail: -1, binding: 'Ctrl+Alt+BracketLeft'},
  next: {label: 'Next task', detail: 1, binding: 'Ctrl+Alt+BracketRight'},
  compose: {label: 'New task', detail: 0, binding: 'Ctrl+Alt+KeyN'},
  pause: {label: 'Pause / resume', detail: 'pause', binding: 'Ctrl+Alt+Space'},
};
const shortcutKey = 'niyyah-focus-shortcuts';
const bindings = Object.fromEntries(Object.entries(shortcutDefinitions).map(([action, item]) => [action, item.binding]));
const registeredShortcuts = {};
try {
  const saved = JSON.parse(localStorage.getItem(shortcutKey));
  for (const action of Object.keys(bindings)) {
    if (typeof saved?.[action] === 'string') bindings[action] = saved[action];
  }
} catch {}
const voice = get('voice');
const settings = get('settings');
const modalOpen = () => voice.open || settings.open || get('welcome').open;
let transcript = get('transcript');
const deadline = get('deadline');
const taskLink = get('task-link');
const taskLinkOpen = get('task-link-open');

if (desktop) taskLinkOpen.onclick = async event => {
  event.preventDefault();
  if (taskLinkOpen.getAttribute('aria-busy') === 'true') return;
  const url = taskLinkOpen.href;
  taskLinkOpen.setAttribute('aria-busy', 'true');
  taskLinkOpen.setAttribute('aria-disabled', 'true');
  taskLinkOpen.setAttribute('aria-label', 'Opening link');
  get('announcement').textContent = 'Opening link.';
  const feedback = new Promise(resolve => setTimeout(resolve, 300));
  try {
    await desktop.invoke('open_task_link', {url});
    get('announcement').textContent = 'Link sent to your browser.';
  } catch (error) {
    get('announcement').textContent = 'Could not open task link: ' + error;
  } finally {
    await feedback;
    taskLinkOpen.removeAttribute('aria-busy');
    taskLinkOpen.removeAttribute('aria-disabled');
    taskLinkOpen.removeAttribute('aria-label');
  }
};
const taskMenu = get('task-menu');
const speech = window.SpeechRecognition || window.webkitSpeechRecognition;
const deadlineFormat = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});

function appendDeadline(description, task) {
  if (!Number.isFinite(task?.deadlineAt)) return;
  const time = document.createElement('time');
  time.className = 'task-deadline';
  time.dateTime = new Date(task.deadlineAt).toISOString();
  time.textContent = 'Due ' + deadlineFormat.format(task.deadlineAt);
  description.append(time);
}

function render() {
  closeTaskMenu();
  const list = get('tasks');
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const glanceFocus = get('glance-focus');
  const glanceNext = get('glance-next');
  const previousGlance = new Map(animate && glanceFocus.getClientRects().length
    ? [glanceFocus, ...glanceNext.children].map(row => [row.dataset.id, row.getBoundingClientRect().top])
    : []);
  glanceFocus.getAnimations().forEach(animation => animation.cancel());
  const previous = new Map(animate ? [...list.children].filter(row => row.getClientRects().length).map(row => [
    row.dataset.id, row.getBoundingClientRect().top
  ]) : []);
  const active = tasks.filter(task => !task.done);
  const completed = tasks.filter(task => task.done);
  get('remaining').textContent = active.length + ' remaining';
  const today = localDay(Date.now());
  const glanceTask = focusedTask() ?? currentTask() ?? dominoOf(tasks, today) ?? active[0];
  get('glance-focus').dataset.id = glanceTask?.id ?? '';
  get('glance-name').textContent = glanceTask?.name ?? 'No upcoming tasks';
  const glanceDescription = get('glance-description');
  glanceDescription.querySelector('.task-deadline')?.remove();
  appendDeadline(glanceDescription, glanceTask);
  const link = webLink(glanceTask?.link);
  taskLinkOpen.hidden = !link;
  if (link) {
    taskLinkOpen.href = link;
    taskLinkOpen.title = new URL(link).host;
  } else {
    taskLinkOpen.removeAttribute('href');
    taskLinkOpen.removeAttribute('title');
  }
  get('glance-focus').classList.toggle('tracking', glanceTask?.startedAt != null);
  get('glance-time').title = glanceTask?.startedAt != null ? 'Time tracking is running' : 'Timer paused';
  get('glance-next').replaceChildren(...active.filter(task => task !== glanceTask).slice(0, 2).map(task => {
    const row = document.createElement('li');
    const description = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'glance-preview-name';
    const time = document.createElement('span');
    name.textContent = task.name;
    time.className = 'glance-time';
    description.append(name);
    appendDeadline(description, task);
    row.append(description, time);
    row.dataset.id = task.id;
    return row;
  }));
  const openIds = active.map(task => task.id);
  const rows = visibleTasks(tasks, 5).map(task => {
    const row = document.createElement('li');
    const running = task.startedAt != null;
    row.className = task.done ? 'task done' : running ? 'task running' : 'task';
    row.dataset.id = task.id;
    // The reorder handle: drag it, or focus it and press Alt+Up / Alt+Down. Every open task can move.
    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.append(Object.assign(document.createElement('span'), {className: 'ic ic-grip'}));
    const reorderable = !task.done;
    handle.classList.toggle('reorderable', reorderable);
    if (reorderable) {
      handle.tabIndex = 0;
      handle.setAttribute('role', 'button');
      handle.setAttribute('aria-label', 'Reorder ' + task.name + '. Press Alt+Up or Alt+Down to move it.');
      handle.title = 'Drag to reorder (or Alt+Up / Alt+Down)';
    } else {
      handle.setAttribute('aria-hidden', 'true');
      handle.title = 'Completed task';
    }
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = task.done;
    box.setAttribute('aria-label', (task.done ? 'Reopen ' : 'Complete ') + task.name);
    const description = document.createElement('div');
    description.className = 'task-description';
    const name = document.createElement('button');
    name.className = 'task-text';
    name.textContent = task.name;
    name.title = 'Edit task description';
    name.setAttribute('aria-label', 'Edit ' + task.name);
    name.onclick = () => editTask(task, name);
    if (running) {
      const status = document.createElement('span');
      status.className = 'sr';
      status.textContent = 'In progress';
      description.append(status);
    }
    description.append(name);
    appendDeadline(description, task);
    const star = isDomino(task, today) ? document.createElement('span') : null;
    if (star) {
      row.classList.add('domino');
      star.className = 'domino-badge';
      star.textContent = '★';
      star.title = 'Today’s Small Domino';
      star.setAttribute('aria-hidden', 'true');
      description.prepend(Object.assign(document.createElement('span'), {className: 'sr', textContent: 'Today’s Small Domino. '}));
    }
    const time = document.createElement('span');
    time.className = 'task-time';
    time.title = 'Tracked time';
    const focused = Boolean(focus && focus.taskId === task.id);
    if (focused) row.classList.add('focused');
    if (focused && focus.paused) row.classList.add('paused');
    row.append(...[handle, box, star, description, time].filter(Boolean));
    row.oncontextmenu = event => openTaskMenu(event, task, name);
    row.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        openTaskMenu(event, task, event.target);
      }
    };
    box.onchange = () => {
      settle();
      task.done = box.checked;
      if (task.done && focused) stopFocus(); // ends the session and stops the task
      else if (task.done && running) stopTask(task);
      if (task.done) tasks = tasks.filter(item => item !== task).concat(task);
      else if (isDomino(task, localDay(Date.now()))) tasks = [task, ...tasks.filter(item => item !== task)]; // back on top
      if (pickerTaskId === task.id) pickerTaskId = null;
      update();
      findRow(task.id)?.querySelector('input').focus();
    };
    if (task.done) return row;

    // The one play/pause control of the row (tasklogic.js `controlFor`): pause what runs, resume a paused
    // focus, offer to switch the focus here, or open the focus picker. It never does nothing.
    const control = controlFor(task, focus);
    const playback = document.createElement('button');
    playback.type = 'button';
    playback.className = 'task-playback';
    playback.dataset.action = control.action;
    playback.dataset.icon = control.icon;
    playback.title = control.label;
    playback.setAttribute('aria-label', control.label + ': ' + task.name);
    playback.onclick = () => {
      useControl(task);
      findRow(task.id)?.querySelector('.task-playback')?.focus();
    };
    row.append(playback);
    enableTaskDrag(handle, row, list);
    handle.onkeydown = event => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      event.preventDefault();
      event.stopPropagation();
      nudgeTask(task, event.key === 'ArrowUp' ? -1 : 1);
    };
    return row;
  });
  void openIds;
  if (!rows.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = 'Add a priority to get started.';
    rows.push(empty);
  }
  // The inline picker sits under the row you asked to focus on. (The focus banner is not in the list: it is
  // its own strip above it, see renderFocus.)
  const at = rows.findIndex(row => row.dataset?.id === pickerTaskId);
  if (pickerTaskId && at >= 0) rows.splice(at + 1, 0, pickerEls.block);
  list.replaceChildren(...rows);
  renderPlan();
  paintClocks();
  sizeDesktop();
  if (previousGlance.size && glanceFocus.getClientRects().length) {
    const glanceRows = [glanceFocus, ...glanceNext.children];
    const positions = glanceRows.map(row => row.getBoundingClientRect().top);
    glanceRows.forEach((row, index) => {
      const before = previousGlance.get(row.dataset.id);
      const offset = before == null ? 12 : before - positions[index];
      if (!offset) return;
      row.animate([
        {transform: 'translateY(' + offset + 'px)', opacity: before == null ? 0 : .72},
        {transform: 'translateY(0)', opacity: 1}
      ], {duration: 420, easing: 'cubic-bezier(.22,.8,.25,1)'});
    });
  }
  if (animate && previous.size) {
    const positions = rows.map(row => row.getBoundingClientRect().top);
    rows.forEach((row, index) => {
      const before = previous.get(row.dataset.id);
      const offset = before == null ? -10 : before - positions[index];
      if (!offset || !row.getClientRects().length) return;
      row.animate([
        {transform: 'translateY(' + offset + 'px)', opacity: before == null ? 0 : 1},
        {transform: 'translateY(0)', opacity: 1}
      ], {duration: 340, easing: 'cubic-bezier(.2,.8,.2,1)'});
    });
  }
}

function editTask(task, button) {
  const editor = document.createElement('input');
  editor.className = 'task-editor';
  editor.maxLength = 300; // Niyyah's limit
  editor.value = task.name;
  editor.setAttribute('aria-label', 'Edit task description');
  button.replaceWith(editor);
  function finish(save, refocus) {
    if (!editor.isConnected) return;
    editor.onblur = null;
    const name = editor.value.trim();
    if (save && name && name !== task.name) {
      const row = editor.closest('.task');
      for (const control of row.querySelectorAll('[aria-label]:not(.task-editor)')) {
        const label = control.getAttribute('aria-label');
        if (label.includes(task.name)) control.setAttribute('aria-label', label.replace(task.name, () => name));
      }
      task.name = name;
      button.textContent = name;
      button.setAttribute('aria-label', 'Edit ' + name);
      if (get('glance-focus').dataset.id === task.id) {
        get('glance-name').textContent = name;
      }
      const preview = [...get('glance-next').children].find(row => row.dataset.id === task.id);
      if (preview) preview.querySelector('.glance-preview-name').textContent = name;
      persist();
    }
    editor.replaceWith(button);
    if (refocus) button.focus();
  }
  editor.onblur = () => finish(true, false);
  editor.onkeydown = event => {
    if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
    event.preventDefault();
    finish(event.key === 'Enter', true);
  };
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
}

function currentTask() {
  return tasks.find(task => task.startedAt != null);
}

function focusedTask() {
  return focus ? tasks.find(task => task.id === focus.taskId) : undefined;
}

// ---- THE clock --------------------------------------------------------------------------------------------
// One source (the shell's awake clock, pushed once a second as `desktop-tick`), one place where time is
// credited (`credit`), one function that writes it to every surface (`paintClocks`). The running task earns
// awake time; with a focus session it earns only on the primary or an allowed window and not while paused
// (tasklogic.js `creditTick`). Row, banner, glance and menu bar all show that same number.

// Apply `delta` awake ms to whatever is running now.
function credit(delta) {
  const task = currentTask();
  if (!task || !(delta > 0)) return false;
  const session = focus && focus.taskId === task.id ? focus : null;
  const out = creditTick(task.trackedMs, session, delta);
  const moved = out.trackedMs !== (task.trackedMs ?? 0) || out.session !== session;
  task.trackedMs = out.trackedMs;
  if (session) focus = out.session;
  return moved;
}

// Before anything changes who earns (start, pause, resume, stop, a window switch): account for the time
// since the last sample under the OLD state. The gap is at most about a second; it is capped so a stalled
// page can never invent time.
function settle() {
  if (!clockSample) return;
  const now = performance.now();
  const gap = Math.min(Math.max(0, now - clockSample.at), 3000);
  if (credit(gap)) persist();
  clockSample = {millis: clockSample.millis + gap, at: now};
}

// A new reading of the awake clock (ms the Mac was awake with the display on).
function onClock(millis) {
  if (!Number.isFinite(millis)) return;
  const previous = clockSample;
  clockSample = {millis: Math.max(millis, previous?.millis ?? 0), at: performance.now()};
  if (previous && credit(creditDelta(previous.millis, millis, Boolean(desktop)))) {
    persist();
    persistFocus();
  }
  if (focus && focusFinished(focus)) finishCountdown();
}

function stopTask(task) {
  if (!task || task.startedAt == null) return;
  settle();
  delete task.startedAt;
}

// Start timing `task`. Only one task runs. While a focus session exists only its own task may run. The
// owner's order is never changed here: the active task is highlighted where it is.
function startTask(task, fromShortcut = false) {
  if (!fromShortcut) shortcutOrder = undefined;
  if (focus && focus.taskId !== task.id) return false;
  const previous = currentTask();
  if (previous === task) return true;
  settle();
  if (previous) delete previous.startedAt;
  task.startedAt = Date.now();
  update();
  get('announcement').textContent = 'Tracking time on ' + task.name + '.';
  return true;
}

function sessionOf(task) {
  return task && focus && focus.taskId === task.id ? focus : null;
}

// Write the clock to every surface in one pass, from one number per task.
function paintClocks() {
  const now = Date.now();
  const shownTask = focusedTask() ?? currentTask();
  function writeTime(time, task) {
    if (!time || !task) return;
    const stamp = clockLabel(task.trackedMs, sessionOf(task));
    if (time.textContent !== stamp) time.textContent = stamp;
  }
  get('glance-time').hidden = !(shownTask ?? tasks.find(task => !task.done));
  for (const row of [get('glance-focus'), ...get('tasks').children, ...get('glance-next').children]) {
    const task = tasks.find(task => task.id === row.dataset.id);
    writeTime(row.querySelector('#glance-time, .task-time, .glance-time'), task);
    row.querySelector('.task-deadline')?.classList.toggle('due-soon', isDueSoon(task, now));
  }
  const banner = focusedTask();
  if (banner) writeTime(focusEls.time, banner);
  // Menu bar: an icon, and at most the clock. Never a window title or task text.
  const title = trayTitle(shownTask ?? null, sessionOf(shownTask));
  if (desktop && title !== lastTrayTitle) {
    lastTrayTitle = title;
    native('set_tray_title', {title});
  }
}

function findRow(id) {
  return [...get('tasks').children].find(row => row.dataset.id === id);
}

function update() {
  persist();
  render();
}

function taskStorageStatus(message = '') {
  const status = get('task-storage-status');
  status.textContent = message;
  status.hidden = !message;
}

function mirrorTasks() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(tasks));
    if (!desktop) taskStorageStatus();
  } catch {
    if (!desktop) taskStorageStatus('Could not save tasks to browser storage.');
  }
}

function persist() {
  if (!taskStoreReady) return;
  syncChanges();
  mirrorTasks();
  if (!desktop) return;
  pendingTasks = structuredClone(tasks);
  void flushTasks();
}

async function flushTasks() {
  if (savingTasks || !pendingTasks) return;
  savingTasks = true;
  try {
    while (pendingTasks) {
      const snapshot = pendingTasks;
      pendingTasks = undefined;
      try {
        await desktop.invoke('save_tasks', {tasks: snapshot});
        taskStorageStatus();
      } catch (error) {
        pendingTasks ??= snapshot;
        taskStorageStatus('Could not save tasks. Niyyah Capture will retry.');
        console.warn('save_tasks', error);
        break;
      }
    }
  } finally {
    savingTasks = false;
  }
}

async function loadTasks() {
  if (!desktop) return;
  try {
    const saved = await desktop.invoke('load_tasks');
    taskStoreReady = true;
    if (Array.isArray(saved)) {
      tasks = saved;
      mirrorTasks();
    } else if (tasks.length) {
      persist();
    }
  } catch (error) {
    taskStorageStatus('Could not load the task file. Task changes will not be saved.');
    console.warn('load_tasks', error);
  }
}

// Reorder by dragging the handle. Mouse events, on purpose: they fire per button, whatever else the system
// reports as held. (With pointer events WebKit turns the left-button release into a `pointermove` when it
// believes another button is down, and the drop was never seen.) The drop line shows where the task lands.
function enableTaskDrag(handle, row, list) {
  handle.onmousedown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.focus();
    const origin = {x: event.clientX, y: event.clientY};
    let target = null;
    let after = false;
    const mark = (next, below) => {
      if (next === target && below === after) return;
      target?.classList.remove('over', 'over-before', 'over-after');
      target = next;
      after = below;
      target?.classList.add('over', after ? 'over-after' : 'over-before');
    };
    const move = moveEvent => {
      if (!row.classList.contains('dragging') &&
          Math.hypot(moveEvent.clientX - origin.x, moveEvent.clientY - origin.y) < 4) return;
      row.classList.add('dragging');
      const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)?.closest('.task');
      const next = hit && hit !== row && list.contains(hit) && !hit.matches('.done') ? hit : null;
      const box = next?.getBoundingClientRect();
      mark(next, Boolean(box) && moveEvent.clientY > box.top + box.height / 2);
    };
    const finish = commit => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('mouseup', up, true);
      window.removeEventListener('blur', cancel);
      const drop = commit && target ? {from: row.dataset.id, to: target.dataset.id, after} : null;
      row.classList.remove('dragging');
      mark(null, false);
      if (drop) reorder(drop.from, drop.to, drop.after);
    };
    const up = upEvent => { if (upEvent.button === 0) finish(true); };
    const cancel = () => finish(false);
    document.addEventListener('mousemove', move, true);
    document.addEventListener('mouseup', up, true);
    window.addEventListener('blur', cancel);
  };
}

function afterMove(moved, item) {
  if (moved === tasks) return false;
  tasks = moved;
  shortcutOrder = undefined;
  update();
  get('announcement').textContent = item.name + ' moved to position ' + (tasks.filter(task => !task.done).indexOf(item) + 1) + '.';
  return true;
}

function reorder(fromId, toId, after = false) {
  const item = tasks.find(task => task.id === fromId);
  return Boolean(item) && afterMove(moveTask(tasks, fromId, toId, after), item);
}

// Keyboard and menu reorder: one place up or down among the open tasks; focus stays on the task's handle.
function nudgeTask(task, delta) {
  if (!afterMove(moveBy(tasks, task.id, delta), task)) {
    get('announcement').textContent = task.name + ' is already ' + (delta < 0 ? 'first.' : 'last.');
  }
  findRow(task.id)?.querySelector('.drag-handle')?.focus();
}

let panelOpen = false;
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let attentionTimer;

// Tray look: 'off' (calm), 'tint' (on an allowed window), 'blink' or 'steady' (the nudge). `forMs` is for
// the timed check-in blink; afterwards the tray goes back to what the focus session calls for.
function trayAttention(mode, forMs) {
  if (!desktop) return;
  clearTimeout(attentionTimer);
  native('set_tray_attention', {mode});
  if (forMs) attentionTimer = setTimeout(() => trayAttention(sessionTray()), forMs);
}
const sessionTray = () => (focus && !focus.paused ? presentFor(focus.state, reduceMotion()).tray : 'off');

function show(focus = false) {
  panelOpen = true;
  get('widget').classList.remove('closed');
  get('widget').inert = false;
  clearTimeout(nativeHideTimer);
  native('show_widget');
  if (focus) expandFromGlance();
}

function expandFromGlance() {
  get('expand').setAttribute('aria-pressed', 'true');
  get('expand').focus();
  sizeDesktop();
}

function setPinned(value) {
  pinned = value;
  get('settings-pin').checked = value;
  get('pin').setAttribute('aria-pressed', String(value));
  return native('pin_widget', { pinned: value });
}

function collapse() {
  clearTimeout(hoverExpandTimer);
  get('widget').classList.remove('hover-expanded');
  get('expand').setAttribute('aria-pressed', 'false');
  closeTaskMenu();
  if (get('widget').contains(document.activeElement)) document.activeElement.blur();
  sizeDesktop();
}

let nativeHideTimer;
function dismiss() {
  panelOpen = false;
  collapse();
  get('widget').classList.add('closed');
  get('widget').inert = true;
  if (desktop) nativeHideTimer = setTimeout(() => native('hide_widget'), 380);
  else get('show').focus();
  scheduleCheckIn();
}

let focusPulseTimeout;
let pulsingRows = [];

function pulseTask(task) {
  clearTimeout(focusPulseTimeout);
  for (const row of pulsingRows) row.classList.remove('focus-pulse');
  pulsingRows = [...document.querySelectorAll('#tasks .task, #glance-focus')]
    .filter(row => row.dataset.id === task.id);
  void get('widget').offsetWidth;
  for (const row of pulsingRows) row.classList.add('focus-pulse');
  focusPulseTimeout = setTimeout(() => {
    for (const row of pulsingRows) row.classList.remove('focus-pulse');
    pulsingRows = [];
  }, 1500);
}

function checkIn(now = Date.now()) {
  if (!preferences.minutes) return;
  next = now + interval();
  if (modalOpen()) return;
  if (desktop && !panelOpen) {
    trayAttention(reduceMotion() ? 'steady' : 'blink', 8000);
    get('announcement').textContent = 'Time for a focus check-in.';
    return;
  }
  show();
  const widget = get('widget');
  if (preferences.shake && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    widget.animate(
      [0, -7, 7, -6, 5, -3, 2, 0].map(x => ({translate: `${x}px 0`})),
      {duration: 620, easing: 'ease-out'}
    );
  }
  widget.classList.remove('checkin-flash');
  void widget.offsetWidth;
  widget.classList.add('checkin-flash');
  get('announcement').textContent = 'Time for a focus check-in.';
}

// Once a second. On the desktop the shell drives it (`desktop-tick`, with the awake clock): a hidden WKWebView
// throttles its own timers, and the menu-bar clock must not stutter while the popup is closed.
function tick(millis) {
  const now = Date.now();
  onClock(desktop ? millis : now);
  if (desktop) syncTick(now);
  if (Math.floor(now / 60000) !== planMinute) renderPlan();
  if (focus) renderFocus();
  if (desktop) void flushTasks();
  paintClocks();
  if (!desktop && preferences.minutes && now >= next) checkIn(now);
  const seconds = Math.max(0, Math.ceil((next - now) / 1000));
  get('countdown').textContent = preferences.minutes ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : 'Off';
}

function openTaskMenu(event, task, trigger) {
  event.preventDefault();
  menuTask = task;
  menuTrigger = trigger;
  taskMenu.hidden = false;
  const widget = get('widget').getBoundingClientRect();
  const anchor = trigger.getBoundingClientRect();
  const scale = appSizes[preferences.appSize];
  const x = ((event.clientX || anchor.left) - widget.left) / scale;
  const y = ((event.clientY || anchor.bottom) - widget.top) / scale;
  taskMenu.style.left = `${Math.max(6, Math.min(x, widget.width / scale - taskMenu.offsetWidth - 6))}px`;
  taskMenu.style.top = `${Math.max(6, Math.min(y, widget.height / scale - taskMenu.offsetHeight - 6))}px`;
  const open = tasks.filter(item => !item.done);
  get('move-up').hidden = get('move-down').hidden = get('pin-domino').hidden = task.done;
  get('pin-domino').textContent = isDomino(task, localDay(Date.now())) ? 'Unstar Small Domino' : '★ Make today’s Small Domino';
  get('move-up').disabled = open[0] === task;
  get('move-down').disabled = open.at(-1) === task;
  (taskMenu.querySelector('button:not([hidden]):not(:disabled)') ?? get('edit-task')).focus();
}

function closeTaskMenu(restoreFocus = false) {
  if (taskMenu.hidden) return;
  taskMenu.hidden = true;
  if (restoreFocus) menuTrigger?.focus();
  menuTask = menuTrigger = undefined;
}

function deadlineInputValue(timestamp) {
  if (!Number.isFinite(timestamp)) return '';
  const local = new Date(timestamp);
  return new Date(timestamp - local.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

// ---- Niyyah side: every new task is also filed in Niyyah (stream, optional product). The link, timer and
// deadline stay in this app. A capture that cannot be queued is reported, never dropped silently.
let niyyahOptions;
const picker = window.NiyyahPicker.mount(get('composer-niyyah'));

async function loadNiyyahOptions(refresh = false, quiet = false) {
  const status = get('niyyah-status');
  try {
    const reply = await desktop.invoke('load_options', {refresh});
    niyyahOptions = reply;
    picker.setOptions(reply);
    schedule = Array.isArray(reply?.schedule) ? reply.schedule : [];
    optionsLoadedAt = Date.now();
    renderPlan();
    return true;
  } catch (error) {
    if (quiet) return false; // a background refresh: the strip keeps the last schedule, nothing is shown
    niyyahOptions = undefined;
    picker.clear();
    status.textContent = 'Niyyah is not reachable yet: ' + error + ' Tasks stay local until it is.';
    status.classList.add('error');
    status.hidden = false;
    return false;
  }
}

async function fileInNiyyah(items) {
  const status = get('niyyah-status');
  const {stream: block, products} = picker.value;
  if (!desktop || !block) return;
  let queued = 0;
  const problems = [];
  for (const item of items) {
    // The task as it is now (it may have started its timer): link, deadline, tracked time and timer go along.
    const task = tasks.find(t => t.id === item.id) ?? item;
    const now = Date.now();
    // The baseline is what this capture says, taken now: anything changed while it is being queued is a change.
    const capture = captureFor(task.name, block, products, task.id, task, now);
    const view = syncView(task);
    try {
      await desktop.invoke('submit_capture', {capture});
      queued++;
      // From now on its edits, completion and timer are sent as changes (see syncChanges).
      const current = tasks.find(t => t.id === task.id);
      if (current) {
        current.filed = true;
        current.sync = view;
      }
    } catch (error) {
      problems.push(String(error));
    }
  }
  if (queued) persist();
  status.classList.toggle('error', problems.length > 0);
  status.textContent = problems.length
    ? `Not filed in Niyyah (${problems.length}): ${problems[0]}`
    : `Filed in Niyyah: ${queued} ${queued === 1 ? 'task' : 'tasks'}.`;
  status.hidden = false;
  sizeDesktop();
}

function openVoice(other, task) {
  if (modalOpen()) return;
  closeTaskMenu();
  editingTask = task;
  captureCurrent = other;
  voice.setAttribute('aria-label', task ? 'Edit task' : other ? 'New task' : 'New priorities');
  get('transcript').hidden = !other;
  get('bulk-transcript').hidden = other;
  transcript = get(other ? 'transcript' : 'bulk-transcript');
  transcript.value = task?.name ?? '';
  deadline.value = deadlineInputValue(task?.deadlineAt);
  taskLink.value = task?.link ?? '';
  taskLink.setCustomValidity('');
  transcript.oninput();
  get('composer-niyyah').hidden = Boolean(task) || !desktop;
  // "Focus on this task": only for a new single task, and only when no focus is running.
  get('focus-toggle').checked = false;
  get('composer-focus-options').hidden = true;
  get('composer-focus').hidden = Boolean(task) || !other || !desktop || Boolean(focus);
  if (!task && desktop) void loadNiyyahOptions();
  get('mic').disabled = !speech;
  get('voice-status').textContent = speech ? '' : 'Dictation is unavailable in this browser.';
  show();
  voice.showModal();
  transcript.focus();
  sizeDesktop();
}

function resetMic() {
  recognition = undefined;
  get('mic').setAttribute('aria-label', 'Start dictation');
  get('mic').setAttribute('aria-pressed', 'false');
}

function toggleMic() {
  if (recognition) {
    recognition.stop();
    return;
  }
  const session = new speech();
  recognition = session;
  const prefix = transcript.value.trim();
  session.lang = document.documentElement.lang || 'en';
  session.continuous = true;
  session.onresult = event => {
    if (recognition !== session) return;
    const results = Array.from(event.results, result => result[0].transcript.trim());
    transcript.value = [prefix, ...results].filter(Boolean).join(captureCurrent ? ' ' : '\n');
    transcript.oninput();
  };
  session.onerror = () => {
    if (recognition !== session) return;
    get('voice-status').textContent = 'Couldn’t transcribe audio. Try again or type instead.';
    resetMic();
  };
  session.onend = () => {
    if (recognition !== session) return;
    resetMic();
    get('voice-status').textContent = '';
  };
  try {
    session.start();
    get('mic').setAttribute('aria-label', 'Stop dictation');
    get('mic').setAttribute('aria-pressed', 'true');
    get('voice-status').textContent = captureCurrent ? 'Listening…' : 'Listening… Pause between priorities.';
  } catch {
    resetMic();
    get('voice-status').textContent = 'Couldn’t start the microphone. Try again or type instead.';
  }
}

get('show').onclick = () => show(true);
get('glance-focus').onclick = expandFromGlance;
get('widget').onclick = event => {
  if (get('expand').getAttribute('aria-pressed') === 'true') return;
  if (event.target.closest('button, a, input, select, textarea, .task')) return;
  expandFromGlance();
};
let hoverExpandTimer;
get('widget').onpointerenter = event => {
  if (event.pointerType !== 'mouse') return;
  hoverExpandTimer = setTimeout(() => { get('widget').classList.add('hover-expanded'); sizeDesktop(); }, 300);
};
get('widget').onpointerleave = () => {
  clearTimeout(hoverExpandTimer);
  get('widget').classList.remove('hover-expanded');
  sizeDesktop();
};
get('expand').onclick = event => {
  const button = event.currentTarget;
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  sizeDesktop();
};
get('close').onclick = dismiss;
function changePin(value) {
  setPinned(value);
  try { localStorage.setItem(alwaysOnTopKey, String(pinned)); } catch {}
}
get('pin').onclick = () => changePin(!pinned);
get('settings-pin').onchange = event => changePin(event.target.checked);
get('checkin-minutes').value = preferences.minutes;
get('settings-shake').checked = preferences.shake;
get('settings-switch').checked = preferences.focusSwitch;
get('settings-browser').value = workBrowser ?? '';
function saveReminders() {
  try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch {}
}
function applyAppSize() {
  get('app-size').value = preferences.appSize;
  document.documentElement.style.setProperty('--app-scale', appSizes[preferences.appSize]);
}
applyAppSize();
get('app-size').onchange = event => {
  preferences.appSize = event.target.value;
  applyAppSize();
  saveReminders();
  sizeDesktop();
};
function scheduleCheckIn() {
  next = Date.now() + interval();
  get('settings-shake').disabled = !preferences.minutes;
  native('schedule_checkin', {seconds: interval() / 1000});
  paintClocks();
}
get('checkin-minutes').onchange = event => {
  preferences.minutes = Number(event.target.value);
  saveReminders();
  scheduleCheckIn();
};
get('settings-shake').onchange = event => {
  preferences.shake = event.target.checked;
  saveReminders();
};
function syncBrowserPreference() {
  if (macDesktop && workBrowser != null) {
    native('set_work_browser', {browser: preferences.focusSwitch ? workBrowser : 'skipped'});
  }
}
get('settings-browser').onchange = event => {
  workBrowser = event.target.value;
  try { localStorage.setItem(browserKey, workBrowser); } catch {}
  syncBrowserPreference();
};
get('settings-switch').onchange = event => {
  preferences.focusSwitch = event.target.checked;
  saveReminders();
  syncBrowserPreference();
};
async function refreshConnection() {
  if (!desktop) return;
  try {
    const current = await desktop.invoke('get_settings');
    get('server-url').value = current.server_url || '';
    get('token-state').textContent = current.has_token ? 'A token is stored in the Keychain.' : 'No token stored yet. Create one in Niyyah, Settings > Devices.';
  } catch (error) {
    get('token-state').textContent = String(error);
  }
  get('token').value = '';
}

get('save-connection').onclick = async () => {
  const status = get('connection-status');
  try {
    await desktop.invoke('save_settings', {serverUrl: get('server-url').value, token: get('token').value});
    get('token').value = ''; // cleared as soon as it is stored
    status.textContent = 'Stored.';
    await refreshConnection();
    await loadNiyyahOptions(true);
    void pullNiyyah();
  } catch (error) {
    get('token').value = '';
    status.textContent = String(error);
  }
};

function openSettings() {
  if (modalOpen()) return;
  void refreshConnection();
  get('connection-status').textContent = '';
  settings.showModal();
  sizeDesktop();
}
get('open-settings').onclick = get('toolbar-settings').onclick = openSettings;
window.addEventListener('desktop-settings', openSettings);
settings.addEventListener('close', sizeDesktop);
window.addEventListener(desktop ? 'desktop-blur' : 'blur', () => {
  if (!voice.open && !settings.open) collapse();
});
get('capture').onclick = () => openVoice(false);
get('different').onclick = () => openVoice(true);
get('edit-task').onclick = () => openVoice(true, menuTask);
get('pin-domino').onclick = () => {
  const task = menuTask;
  closeTaskMenu();
  if (task) toggleDomino(task);
};
for (const [id, delta] of [['move-up', -1], ['move-down', 1]]) {
  get(id).onclick = () => {
    const task = menuTask;
    closeTaskMenu();
    if (task) nudgeTask(task, delta);
  };
}
// mousedown, not pointerdown: it fires for the left button whatever other button the system reports as held.
document.addEventListener('mousedown', event => {
  if (!taskMenu.contains(event.target)) closeTaskMenu();
});
function eventBinding(event) {
  if (event.isComposing || !/^(Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-2])|BracketLeft|BracketRight|Space)$/.test(event.code)) return;
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
  return [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    event.metaKey && 'Super',
    event.code,
  ].filter(Boolean).join('+');
}

function shortcutLabel(binding, compact = false) {
  const labels = {
    Alt: macDesktop ? (compact ? '⌥' : 'Option') : 'Alt',
    Ctrl: macDesktop && compact ? '⌃' : 'Ctrl',
    Super: macDesktop ? (compact ? '⌘' : 'Command') : (compact ? 'Win' : 'Super'),
    Shift: compact ? (macDesktop ? '⇧' : 'Shft') : 'Shift',
    BracketLeft: '[',
    BracketRight: ']',
  };
  return binding.split('+').map(part => labels[part] ?? part.replace(/^(Key|Digit)/, '')).join(compact && macDesktop ? '' : '+');
}

function renderShortcutGuide() {
  const guide = get('shortcut-guide');
  const labels = {previous: 'Prev', next: 'Next', compose: 'New', pause: 'Pause/Resume'};
  guide.replaceChildren(...Object.entries(shortcutDefinitions).map(([action, {label}]) => {
    const item = document.createElement('li');
    const key = document.createElement('kbd');
    key.textContent = shortcutLabel(bindings[action], true);
    item.setAttribute('aria-label', label + ' ' + shortcutLabel(bindings[action]));
    item.title = item.getAttribute('aria-label');
    item.append(key, ' ' + labels[action]);
    return item;
  }));
}

async function registerShortcut(action, binding) {
  if (!desktop) return;
  const registered = await desktop.invoke('set_task_shortcut', {action, binding, previous: registeredShortcuts[action] ?? null});
  if (registered) registeredShortcuts[action] = binding;
  return registered;
}

for (const [action, {label}] of Object.entries(shortcutDefinitions)) {
  const row = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'text';
  input.readOnly = true;
  input.value = shortcutLabel(bindings[action]);
  input.title = 'Focus this field and press a new shortcut';
  input.addEventListener('focus', () => {
    get('shortcut-status').textContent = 'Press a shortcut using Control, Alt, or Command.';
  });
  input.addEventListener('keydown', async event => {
    const binding = eventBinding(event);
    if (!binding || event.repeat) return;
    event.preventDefault();
    if (binding === bindings[action]) return;
    const status = get('shortcut-status');
    if (Object.entries(bindings).some(([other, value]) => other !== action && value === binding)) {
      status.textContent = 'That shortcut is already in use.';
      return;
    }
    const controls = get('shortcut-settings');
    if (controls.disabled) return;
    controls.disabled = true;
    try {
      const registered = await registerShortcut(action, binding);
      bindings[action] = binding;
      input.value = shortcutLabel(binding);
      try { localStorage.setItem(shortcutKey, JSON.stringify(bindings)); } catch {}
      renderShortcutGuide();
      status.textContent = desktop && !registered ? 'Saved for use while Niyyah Capture is focused.' : 'Shortcut saved.';
    } catch {
      status.textContent = 'That shortcut could not be registered. Try another combination.';
    } finally {
      controls.disabled = false;
    }
  });
  row.append(label, input);
  get('shortcut-controls').append(row);
}
renderShortcutGuide();

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && taskMenu.hidden && !modalOpen() && !editingTask && !document.querySelector('.task-editor')) {
    event.preventDefault();
    dismiss();
    return;
  }
  if (event.key === 'Escape' && !taskMenu.hidden) {
    event.preventDefault();
    closeTaskMenu(true);
    return;
  }
  if (event.key === 'Tab' && !taskMenu.hidden) closeTaskMenu(true);
  const binding = eventBinding(event);
  const action = Object.keys(bindings).find(action => bindings[action] === binding);
  if (!action || registeredShortcuts[action] === binding || modalOpen()) return;
  event.preventDefault();
  if (!event.repeat) useShortcut(shortcutDefinitions[action].detail);
});
window.addEventListener('desktop-shortcut', event => useShortcut(event.detail));

function useShortcut(direction) {
  if (modalOpen()) return;
  if (direction === 'pause') {
    // One play/pause: with a focus session the shortcut pauses and resumes the session (and so its task).
    if (focus) {
      pauseFocus(!focus.paused);
      return;
    }
    const running = currentTask();
    if (running) {
      stopTask(running);
      update();
      get('announcement').textContent = 'Timer paused.';
    } else {
      const task = tasks.find(task => !task.done);
      if (task) startTask(task, true);
    }
    return;
  }
  if (!direction) {
    openVoice(true);
    return;
  }
  const active = tasks.filter(task => !task.done);
  if (!active.length) return;
  if (!shortcutOrder || active.some(task => !shortcutOrder.includes(task))) shortcutOrder = active;
  const order = shortcutOrder.filter(task => active.includes(task));
  const index = order.indexOf(focusedTask() ?? currentTask());
  const target = order[cycleTarget(order, index, direction)];
  show(true);
  // While a focus session runs, moving to another task is a visible question, never a silent switch.
  if (focus) {
    if (target.id !== focus.taskId) openSwitch(target);
    return;
  }
  startTask(target, true);
}

// The row's play/pause control, and the banner's.
function useControl(task) {
  const {action} = controlFor(task, focus);
  if (action === 'pause') {
    if (sessionOf(task)) pauseFocus(true);
    else {
      stopTask(task);
      update();
      get('announcement').textContent = 'Timer paused.';
    }
  } else if (action === 'resume') pauseFocus(false);
  else if (action === 'switch') openSwitch(task);
  else togglePicker(task);
}
voice.onclick = event => {
  if (event.target !== voice) return;
  const bounds = voice.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) voice.close();
};
get('mic').onclick = toggleMic;
get('transcript').oninput = get('bulk-transcript').oninput = () => {
  get('save').disabled = !transcript.value.trim();
};
voice.onclose = () => {
  const task = editingTask;
  editingTask = undefined;
  if (task) findRow(task.id)?.querySelector('.task-text').focus();
  sizeDesktop();
  const session = recognition;
  resetMic();
  session?.abort();
};
taskLink.oninput = () => taskLink.setCustomValidity('');
get('voice-form').onsubmit = event => {
  event.preventDefault();
  const names = namesFrom(transcript.value, captureCurrent);
  if (!names.length) return;
  const link = webLink(taskLink.value.trim());
  if (taskLink.value.trim() && !link) {
    taskLink.setCustomValidity('Enter an http or https link without a username or password.');
    taskLink.reportValidity();
    return;
  }
  // The form is `novalidate`, and its fields are checked here. WebKit reports a date field that was emptied
  // from script (every time this dialog opens after a task with a deadline) as invalid, and the browser's own
  // validation then refused every Save without a word. A half-typed date is still refused, visibly.
  if (deadline.validity.badInput) {
    deadline.reportValidity();
    return;
  }
  const deadlineAt = deadline.value ? new Date(deadline.value).getTime() : null;
  if (editingTask) {
    editingTask.name = names[0];
    editingTask.link = link || null;
    if (deadline.value !== deadlineInputValue(editingTask.deadlineAt)) editingTask.deadlineAt = deadlineAt;
    update();
    voice.close();
    get('announcement').textContent = 'Task updated.';
    return;
  }
  const added = names.map(name => ({id: crypto.randomUUID(), name, done: false, deadlineAt, link: link || null}));
  const wantFocus = get('focus-toggle').checked && !get('composer-focus').hidden;
  const focusChoice = wantFocus ? composerFocus.read() : null;
  if (wantFocus && !focusChoice) {
    get('voice-status').textContent = 'Pick a main window, or turn Focus off.';
    return;
  }
  tasks.splice(insertAt(tasks, localDay(Date.now())), 0, ...added);
  // One step: the task is created, filed in Niyyah, and (with Focus on) its focus starts on that same task.
  // Without Focus a single new task starts its timer, unless a focus session is running: that session keeps
  // the clock, and the new task simply joins the list.
  if (focusChoice) startFocus(added[0], focusChoice);
  else if (captureCurrent && !focus) startTask(added[0]);
  else update();
  void fileInNiyyah(added);
  voice.close();
  show();
  get('announcement').textContent = names.length + ' priorities added.';
};

// How tall the window would like to be: the content's natural height. The page never caps itself to the
// window it happens to have (that was a loop: a short window kept the content short, so the window never
// grew). The cap is the screen: `--avail` is the tallest the shell allows (work area minus a margin), which
// the shell returns from `resize_widget`; the list and the dialogs scroll inside only beyond that.
function naturalHeight() {
  const widget = get('widget');
  const body = widget.querySelector('.widget-body');
  let height = widget.offsetHeight;
  if (body && body.offsetParent) height = height - body.clientHeight + body.scrollHeight;
  const dialog = [settings, get('welcome'), voice].find(item => item.open);
  if (dialog) height = Math.max(height, dialog.scrollHeight + (dialog.offsetHeight - dialog.clientHeight) + 12);
  return height;
}

function applyAvail(capPx) {
  const scale = appSizes[preferences.appSize];
  if (Number.isFinite(capPx) && capPx > 0) screenCap = capPx;
  document.documentElement.style.setProperty('--avail', ((screenCap ?? 2000) / scale) + 'px');
}
let screenCap; // tallest window the shell allows on this screen, in px

let sizeLocked = false; // an open dropdown menu must not resize the window under it
let sizeAgain = false;
let sizing = false;
async function sizeDesktop() {
  if (!desktop || sizeLocked) return;
  if (sizing) { sizeAgain = true; return; }
  sizing = true;
  try {
    do {
      sizeAgain = false;
      const scale = appSizes[preferences.appSize];
      const cap = await desktop.invoke('resize_widget', {
        width: Math.round(420 * scale),
        height: Math.ceil((naturalHeight() + 24) * scale),
      }).catch(error => console.warn('resize_widget', error));
      if (cap !== screenCap && Number.isFinite(cap)) {
        applyAvail(cap);
        sizeAgain = true; // the cap changed what fits: measure once more
      }
    } while (sizeAgain);
  } finally {
    sizing = false;
  }
}
if (window.NiyyahDropdown) {
  window.NiyyahDropdown.onOpenChange(open => { sizeLocked = open; if (!open) sizeDesktop(); });
}

if (desktop) {
  document.querySelector('.widget-top').addEventListener('mousedown', event => {
    if (event.button !== 0 || event.target.closest('button')) return;
    event.preventDefault();
    native('start_widget_drag');
  });
}

// A plain timer reminds you of its task on every window switch. A focus session does not: it knows which
// windows are fine, and its own reminder ("Back to ...") must not be replaced by this one.
window.addEventListener('desktop-window-switch', () => {
  const task = currentTask();
  if (preferences.focusSwitch && task && !focus) {
    native('show_task_reminder', {title: task.name});
  }
});

window.addEventListener('desktop-focus-switch', () => {
  const task = currentTask();
  if (preferences.focusSwitch && task && !settings.open && !voice.open && !get('widget').classList.contains('closed')) {
    pulseTask(task);
  }
});

// ---- Focus is part of the task: one task, one primary window (+ optional allowed windows). -----------
// There is no separate Focus screen. You start it where you make the task (the composer's "Focus on this task"
// switch) or from the play control on a task row. The Rust side watches (window_focus.rs) and sends
// `focus-state` events: primary, allowed, away, lost. The session lives here, is saved to focus.json, and each
// finished session is appended to sessions.jsonl. Window names stay in this app: never in a capture or a
// syncable record.
//
// Invariants (tasklogic.js `normalize` restores them at load; every path below keeps them):
//   - a session belongs to one open task; while it is not paused that task is THE running task;
//   - while it is paused nothing runs; no other task can be started without ending or switching the session;
//   - there is one clock (see `credit`): the session never shows a number of its own.
let focus = null;
let focusTarget = null;     // the last primary window, to preselect next time
let focusSavedAt = 0;
let lastTrayTitle;
let focusWindows = [];
let focusTrusted = false;
let windowsPolledAt = 0;
let pickerTaskId = null;
let pickerSwitch = false;   // the inline block under a row asks "switch the focus here?" instead of picking windows

const winLabel = w => (w.title ? w.app + ' — ' + w.title : w.app);
const toShell = w => ({app: w.app, bundle_id: w.bundleId ?? w.bundle_id, title: w.title || ''});
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

function pushTargets() {
  native('set_focus_targets', focus ? {primary: toShell(focus.primary), allowed: focus.allowed.map(toShell)} : {primary: null, allowed: []});
}

// The focus banner: a strip of its own between the title bar and the task list (never inside the list).
// State, THE clock, pause/resume, end, and a "Windows" switch that opens the window list on request.
const focusEls = (() => {
  const block = get('focus-banner');
  const chip = el('div', 'focus-chip');
  const label = el('span');
  label.id = 'focus-label';
  const away = el('span', 'focus-away');
  away.id = 'focus-away';
  const time = el('strong');
  time.id = 'focus-time';
  const pause = el('button', 'icon');
  pause.id = 'focus-pause'; pause.type = 'button';
  pause.append(el('span', 'ic ic-pause'));
  const stop = el('button', 'icon');
  stop.id = 'focus-stop'; stop.type = 'button';
  stop.setAttribute('aria-label', 'End focus'); stop.title = 'End focus';
  stop.append(el('span', 'ic ic-x'));
  const toggle = el('button', 'focus-windows-toggle', 'Windows');
  toggle.id = 'focus-windows-toggle'; toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'focus-windows');
  toggle.title = 'Show or change the windows of this focus';
  chip.append(el('span', 'ic ic-timer'), label, away, time, toggle, pause, stop);
  const windows = el('ul', 'focus-windows');
  windows.id = 'focus-windows';
  windows.setAttribute('aria-label', 'Focus windows');
  windows.hidden = true;
  block.append(chip, windows);
  toggle.onclick = () => {
    windows.hidden = !windows.hidden;
    toggle.setAttribute('aria-expanded', String(!windows.hidden));
    if (!windows.hidden) void pollWindows();
    renderWindowList();
    sizeDesktop();
  };
  return {block, chip, label, away, time, pause, stop, toggle, windows};
})();

const KIND_TAG = {primary: 'Primary', allowed: 'Allowed', other: ''};

function renderWindowList() {
  const list = focusEls.windows;
  if (!focus || list.hidden) { list.replaceChildren(); return; }
  list.replaceChildren(...windowRows(focus, focusWindows).map(row => {
    const item = el('li', 'fw');
    item.dataset.kind = row.kind;
    const main = el('button', 'fw-main');
    main.type = 'button';
    main.title = row.kind === 'primary' ? 'Primary window' : 'Make this the primary window';
    main.disabled = row.kind === 'primary';
    main.append(el('span', 'fw-name', winLabel(row)), el('span', 'fw-tag', row.closed ? 'Closed' : KIND_TAG[row.kind]));
    main.onclick = () => { settle(); focus = setPrimary(focus, row); focusChanged(); };
    item.append(main);
    if (row.kind !== 'primary') {
      const allow = el('button', 'fw-allow', row.kind === 'allowed' ? 'Remove' : 'Allow');
      allow.type = 'button';
      allow.title = row.kind === 'allowed' ? 'Stop treating this window as fine to use' : 'Mark this window as fine to use';
      allow.setAttribute('aria-pressed', String(row.kind === 'allowed'));
      allow.onclick = () => { settle(); focus = toggleAllowed(focus, row); focusChanged(); };
      item.append(allow);
    }
    return item;
  }));
}

let bannerShown = null;
function renderFocus() {
  const shown = Boolean(focus);
  focusEls.block.hidden = !shown;
  const state = focus ? (focus.paused ? 'paused' : focus.state) : '';
  focusEls.chip.dataset.state = state;
  if (focus) {
    focusEls.label.textContent = focus.paused ? 'Paused · ' + focus.taskName : focus.state === 'primary' ? focus.taskName
      : focus.state === 'allowed' ? focus.taskName + ' · allowed window'
      : focus.state === 'away' ? 'Away · back to ' + focus.primary.app : focus.primary.app + ' window closed';
    // Away time is a labelled extra, shown only while you are away. It is never the clock.
    const away = !focus.paused && (focus.state === 'away' || focus.state === 'lost');
    focusEls.away.hidden = !away;
    focusEls.away.textContent = away ? 'Away ' + formatStamp(focus.awayMs) : '';
    focusEls.chip.title = winLabel(focus.primary);
    // The same state, label and icon as the focused task's row control.
    const task = focusedTask();
    const control = task ? controlFor(task, focus) : {label: 'Pause focus', icon: 'pause'};
    focusEls.pause.setAttribute('aria-label', control.label);
    focusEls.pause.title = control.label;
    focusEls.pause.firstElementChild.className = 'ic ic-' + control.icon;
    if (desktop && panelOpen && !focusEls.windows.hidden && Date.now() - windowsPolledAt > 4000) void pollWindows();
  } else if (!focusEls.windows.hidden) {
    focusEls.windows.hidden = true;
    focusEls.toggle.setAttribute('aria-expanded', 'false');
  }
  renderWindowList();
  paintClocks();
  const key = shown + '|' + state + '|' + focusEls.windows.hidden;
  if (key !== bannerShown) {
    bannerShown = key;
    sizeDesktop();
  }
}

function persistFocus(force = false) {
  const now = Date.now();
  if (!desktop || (!force && now - focusSavedAt < 5000)) return;
  focusSavedAt = now;
  native('save_focus_state', {state: {primary: focusTarget, session: focus}});
}

// The windows or the primary changed: tell the watcher, save, redraw.
function focusChanged() {
  focusTarget = focus ? focus.primary : focusTarget;
  pushTargets();
  trayAttention(sessionTray());
  persistFocus(true);
  renderFocus();
}

async function loadFocus() {
  let saved;
  if (desktop) {
    try {
      saved = await desktop.invoke('load_focus_state');
    } catch (error) {
      console.warn('load_focus_state', error);
    }
  }
  if (saved?.primary) focusTarget = saved.primary;
  // The app restarts on the primary; whatever was saved is made consistent with the task list.
  const restored = saved?.session?.primary ? {...saved.session, state: 'primary'} : null;
  const fixed = normalize(tasks, restored);
  const changed = fixed.tasks.some((task, index) => task !== tasks[index]) || Boolean(fixed.dropped);
  tasks = fixed.tasks;
  focus = fixed.session;
  if (fixed.dropped) native('log_focus_session', {session: focusRecord(fixed.dropped, Date.now())});
  if (focus) pushTargets();
  if (changed) {
    persist();
    persistFocus(true);
  }
  renderFocus();
}

function startFocus(task, options) {
  settle();
  if (focus) endSession();
  for (const other of tasks) if (other !== task) delete other.startedAt;
  if (task.startedAt == null) task.startedAt = Date.now();
  focus = newSession(task, options.primary, options.allowed, options.mode, options.minutes, Date.now());
  pickerTaskId = null;
  shortcutOrder = undefined;
  focusChanged();
  update();
  get('announcement').textContent = 'Focus started on ' + task.name + ', primary window ' + options.primary.app + '.';
}

// Log the session and stop its task. Callers settle first and redraw after.
function endSession() {
  if (!focus) return;
  const task = focusedTask();
  native('log_focus_session', {session: focusRecord(focus, Date.now())});
  focus = null;
  if (task) delete task.startedAt;
}

function stopFocus(message = 'Focus ended.') {
  if (!focus) return;
  settle();
  endSession();
  pushTargets();
  trayAttention('off');
  persistFocus(true);
  update();
  renderFocus();
  get('announcement').textContent = message;
}

function pauseFocus(paused) {
  if (!focus || focus.paused === paused) return;
  settle(); // credit up to this instant under the old state, then change it
  focus = focusPause(focus, paused);
  const task = focusedTask();
  for (const other of tasks) if (other !== task || paused) delete other.startedAt;
  if (task && !paused && task.startedAt == null) task.startedAt = Date.now();
  if (!paused) pushTargets(); // re-read where you are
  trayAttention(sessionTray());
  persistFocus(true);
  update();
  renderFocus();
  get('announcement').textContent = paused ? 'Focus paused.' : 'Focus resumed.';
}

function finishCountdown() {
  native('show_task_reminder', {title: 'Focus time is up'});
  show();
  stopFocus('Focus time is up.');
}

// The banner button is the same control as the focused task's row button.
focusEls.pause.onclick = () => { const task = focusedTask(); if (task) useControl(task); };
focusEls.stop.onclick = () => stopFocus();

// The switch-away alert: the popup shakes (when it is open) while the tray icon blinks and the full-screen
// reminder names the window to go back to. Reduce Motion: static highlight, no shake.
function shakePanel() {
  if (!panelOpen || reduceMotion()) return;
  get('widget').animate([0, -7, 7, -6, 5, -3, 2, 0].map(x => ({translate: `${x}px 0`})), {duration: 620, easing: 'ease-out'});
}

async function pollWindows() {
  windowsPolledAt = Date.now();
  try {
    const list = await desktop.invoke('list_focus_windows');
    focusWindows = list.windows;
    focusTrusted = list.trusted;
    if (focus) renderWindowList();
  } catch (error) {
    console.warn('list_focus_windows', error);
  }
}

window.addEventListener('focus-state', event => {
  if (!focus || focus.paused) return;
  const state = event.detail; // 'primary' | 'allowed' | 'away' | 'lost'
  if (focus.state === state) return;
  settle(); // the time up to the switch belongs to the old state
  focus = focusState(focus, state);
  const look = presentFor(state, reduceMotion());
  trayAttention(look.tray);
  if (look.shake) shakePanel();
  persist();
  persistFocus(true);
  renderFocus();
  if (state === 'away') {
    native('show_task_reminder', {title: 'Back to ' + focus.primary.app});
    if (panelOpen && !get('widget').classList.contains('closed')) pulseTask(focusedTask() ?? {id: ''});
    get('announcement').textContent = 'You left your focus windows.';
  } else if (state === 'lost') {
    native('show_task_reminder', {title: focus.primary.app + ' window closed'});
    get('announcement').textContent = 'The primary window was closed.';
  } else if (state === 'allowed') {
    get('announcement').textContent = 'On an allowed window.';
  } else {
    get('announcement').textContent = 'Back on the primary window.';
  }
});

// ---- The window choices (primary, allowed, timer), used by the composer and by a task row's inline picker.
function makeFocusOptions() {
  const root = el('div', 'focus-options');
  const windowItems = () => focusWindows.map((win, index) => ({value: String(index), label: winLabel(win)}));
  const primary = window.NiyyahDropdown.create({
    label: 'Main window', placeholder: 'Choose a window',
    onChange: value => { allowed.setDisabled(value == null ? [] : [value]); },
  });
  const allowed = window.NiyyahDropdown.create({label: 'Also fine to use (optional)', placeholder: 'None', multi: true});
  const row = (label, dd) => {
    const wrap = el('div', 'pk-row');
    wrap.append(el('span', 'pk-label', label), dd.el);
    return wrap;
  };
  const primaryRow = row('Main window', primary);
  const allowedRow = row('Also fine to use', allowed);
  const modeRow = el('div', 'pk-row');
  const mode = el('select');
  mode.setAttribute('aria-label', 'Timer');
  mode.append(new Option('Count up', 'up'), new Option('Countdown', 'down'));
  modeRow.append(el('span', 'pk-label', 'Timer'), mode);
  const minutesRow = el('div', 'pk-row');
  const minutes = el('input');
  minutes.type = 'number'; minutes.min = '1'; minutes.max = '240'; minutes.value = '25';
  minutes.setAttribute('aria-label', 'Minutes');
  minutesRow.append(el('span', 'pk-label', 'Minutes'), minutes);
  minutesRow.hidden = true;
  const hint = el('p', 'focus-hint');
  const grant = el('button', null, 'Allow window titles');
  grant.type = 'button'; grant.hidden = true;
  root.append(primaryRow, allowedRow, modeRow, minutesRow, hint, grant);

  mode.onchange = () => { minutesRow.hidden = mode.value !== 'down'; sizeDesktop(); };
  grant.onclick = async () => {
    await native('request_accessibility');
    hint.textContent = 'Allow Niyyah Capture in System Settings > Privacy & Security > Accessibility, then try again.';
  };

  return {
    root,
    async load() {
      await pollWindows();
      primary.setOptions(windowItems(), []);
      allowed.setOptions(windowItems(), []);
      const previous = focusTarget ? focusWindows.findIndex(win => win.bundle_id === focusTarget.bundleId && (win.title || '') === (focusTarget.title || '')) : -1;
      const first = previous >= 0 ? previous : (focusWindows.length ? 0 : -1);
      if (first >= 0) { primary.setValue(String(first)); allowed.setDisabled([String(first)]); }
      allowedRow.hidden = focusWindows.length < 2;
      hint.textContent = !focusWindows.length ? 'No open windows found.' : focusTrusted ? ''
        : 'Window titles need the Accessibility permission. Without it, focus works for the whole app. Window names stay on this Mac.';
      grant.hidden = focusTrusted;
      sizeDesktop();
    },
    read() {
      const chosen = primary.value;
      return readFocusOptions(focusWindows, chosen == null ? NaN : Number(chosen), allowed.value.map(Number), mode.value, minutes.value);
    },
  };
}

// Composer: "Focus on this task" makes the new task and its focus one step.
const composerFocus = makeFocusOptions();
get('composer-focus-options').append(composerFocus.root);
get('focus-toggle').onchange = event => {
  get('composer-focus-options').hidden = !event.target.checked;
  if (event.target.checked) void composerFocus.load();
  sizeDesktop();
};

// A task row's play control opens this block right under the row. With no focus running it is the window
// picker (Start focus, or "Timer only" to time the task without watching a window). While another task holds
// the focus it is one question: switch the focus here?
const pickerEls = (() => {
  const block = el('li', 'task-focus-block row-picker');
  const options = makeFocusOptions();
  const start = el('button', 'primary', 'Start focus');
  start.type = 'button';
  const plain = el('button', null, 'Timer only');
  plain.type = 'button';
  plain.title = 'Time this task without watching a window';
  const cancel = el('button', null, 'Cancel');
  cancel.type = 'button';
  const status = el('p', 'focus-hint');
  const question = el('p', 'switch-question');
  block.append(question, options.root, status, el('div', 'row-picker-actions'));
  block.lastElementChild.append(cancel, plain, start);
  start.onclick = () => {
    const task = tasks.find(item => item.id === pickerTaskId);
    if (!task) return;
    if (pickerSwitch) {
      if (!focus) return;
      // Same windows, a fresh count-up session on the new task; the old session is logged.
      startFocus(task, {primary: focus.primary, allowed: focus.allowed, mode: 'up', minutes: 0});
      return;
    }
    const chosen = options.read();
    if (!chosen) { status.textContent = 'Pick a window first, or use Timer only.'; return; }
    startFocus(task, chosen);
  };
  plain.onclick = () => {
    const task = tasks.find(item => item.id === pickerTaskId);
    pickerTaskId = null;
    if (task && !startTask(task)) update();
  };
  cancel.onclick = () => { pickerTaskId = null; update(); };
  return {block, options, status, question, start, plain};
})();

function showPicker(task, asSwitch) {
  pickerTaskId = task.id;
  pickerSwitch = asSwitch;
  pickerEls.status.textContent = '';
  pickerEls.options.root.hidden = asSwitch;
  pickerEls.plain.hidden = asSwitch;
  pickerEls.question.hidden = !asSwitch;
  pickerEls.question.textContent = asSwitch ? 'Focus is on “' + focus.taskName + '”. Switch it to this task? The windows stay the same.' : '';
  pickerEls.start.textContent = asSwitch ? 'Switch focus' : 'Start focus';
  update();
  pickerEls.block.scrollIntoView({block: 'nearest'});
}

async function togglePicker(task) {
  if (modalOpen()) return;
  if (pickerTaskId === task.id) { pickerTaskId = null; update(); return; }
  if (focus) { openSwitch(task); return; }
  showPicker(task, false);
  await pickerEls.options.load();
}

// Play on another row while a focus session runs: a visible, one-step question under that row.
function openSwitch(task) {
  if (!focus || modalOpen() || task.done || task.id === focus.taskId) return;
  if (pickerTaskId === task.id && pickerSwitch) { pickerTaskId = null; update(); return; }
  showPicker(task, true);
  get('announcement').textContent = 'Switch focus to ' + task.name + '?';
}

// ---- Two-way sync with Niyyah (docs/capture-api.md). ------------------------------------------------------
// Every task this app filed (`filed`, set when its capture is queued, or when Niyyah lists it) is kept in step:
//   - out: an edit of its name, link or deadline, done/undone, and every timer start, pause and stop is queued as
//     a change (`queue_task_change`, kept on disk and sent in the background, offline-safe). The tracked time and
//     the timer start go with every timer change, so Niyyah Web's Orbit pulse and Sankey Actual mix follow.
//   - in: `pull_tasks` (at start, when the panel opens, after a wake, every 5 minutes) merges what was changed
//     on the web (tasklogic.js `mergeRemote`): never a value that is still on its way from here, never the clock
//     of a running or focused task.
// Window names, apps, allowed windows, focus sessions and the Small Domino pin never leave this Mac: the change
// and capture types have no field for them (core/src/sync.rs, core/src/payload.rs; both tested).
const PULL_EVERY_MS = 5 * 60000;
const OPTIONS_EVERY_MS = 15 * 60000;
const syncInFlight = new Set();
const syncFailed = new Map(); // task id -> the state that could not be queued (not retried until it changes)
const refusalResent = new Set(); // task ids whose full state was resent once after Niyyah refused a change
const touchedAt = new Map(); // task id -> when its last change was queued
let pulling = false;
let lastPullAt = 0;
let optionsLoadedAt = 0;
let lastWallTick = 0;
let schedule = [];
let planMinute = -1;
let planKey = '';

function syncChanges() {
  if (!desktop) return;
  const now = Date.now();
  for (const task of tasks) {
    if (!task.filed || syncInFlight.has(task.id)) continue;
    if (!task.sync) { task.sync = syncView(task); continue; }
    const change = changeFor(task.sync, task, now);
    if (!change) continue;
    const view = syncView(task);
    const viewKey = JSON.stringify(view);
    if (syncFailed.get(task.id) === viewKey) continue; // refused as it is: tried again once the task changes
    syncInFlight.add(task.id);
    touchedAt.set(task.id, now);
    desktop.invoke('queue_task_change', {clientId: task.id, change})
      .then(() => {
        syncFailed.delete(task.id);
        // Queued: this is now what Niyyah was told. (Refused before the queue: the baseline stays, so nothing in
        // this change is marked as sent; it is retried as soon as the task changes again.)
        const current = tasks.find(t => t.id === task.id);
        if (current) current.sync = view;
        if (get('sync-status').dataset.kind === 'change') showSync('');
      }, error => {
        syncFailed.set(task.id, viewKey);
        showSync('Not sent to Niyyah: ' + error, false);
      })
      .finally(() => {
        syncInFlight.delete(task.id);
        persist(); // saves the new baseline and sends anything that changed meanwhile
        void refreshSyncState();
      });
  }
}

function busyEditing() {
  return voice.open || pickerTaskId != null || Boolean(document.querySelector('.task-editor, .task.dragging')) || !taskStoreReady;
}

async function pullNiyyah() {
  if (!desktop || pulling || busyEditing()) return;
  pulling = true;
  const started = Date.now();
  lastPullAt = started;
  try {
    const reply = await desktop.invoke('pull_tasks');
    if (!reply || busyEditing()) return; // the next pull merges it
    const skip = new Set(Array.isArray(reply.pending) ? reply.pending : []);
    for (const id of syncInFlight) skip.add(id);
    for (const [id, at] of touchedAt) if (at >= started - 1000) skip.add(id);
    settle(); // credit the running task up to now before its object is replaced
    const out = mergeRemote(tasks, reply.tasks, {skip, focusId: focus?.taskId ?? null, now: Date.now()});
    for (const fix of out.fixes) {
      touchedAt.set(fix.id, Date.now());
      native('queue_task_change', {clientId: fix.id, change: fix.change});
    }
    if (out.changed) {
      tasks = out.tasks;
      update();
      get('announcement').textContent = 'Tasks updated from Niyyah.';
    }
    if (get('sync-status').dataset.kind === 'pull') showSync('');
  } catch (error) {
    const text = String(error);
    // Not set up yet, offline, or a server without the sync routes: quiet, the next pull tries again. A refused
    // token is said plainly.
    if (/refused|HTTP 40[13]/.test(text)) showSync(text, false, 'pull');
  } finally {
    pulling = false;
    void refreshSyncState();
  }
}

// Changes Niyyah refused for good (a 422), or a token it refused: shown under the list with Dismiss.
async function refreshSyncState() {
  if (!desktop) return;
  let state;
  try { state = await desktop.invoke('sync_state'); } catch { return; }
  if (!state) return;
  const status = get('sync-status');
  const refusedIds = new Set((state.refused ?? []).map(r => r.client_id));
  for (const id of refusalResent) if (!refusedIds.has(id)) refusalResent.delete(id);
  let resend = false;
  for (const id of refusedIds) {
    const task = tasks.find(t => t.id === id);
    if (!task || refusalResent.has(id)) continue;
    // A refused change is replaced by the next one, so its good values would be lost: resend the task's whole
    // state once (an empty baseline makes every field a change). If that is refused too, it is shown.
    refusalResent.add(id);
    task.sync = {};
    resend = true;
  }
  if (resend) { persist(); return; }
  if (state.refused?.length) {
    const first = state.refused[0];
    const name = tasks.find(t => t.id === first.client_id)?.name ?? 'a task';
    showSync('Niyyah refused a change to “' + name + '”' + (state.refused.length > 1 ? ' and ' + (state.refused.length - 1) + ' more' : '') + ': ' + first.error, true, 'refused');
    status.dataset.ids = JSON.stringify(state.refused.map(r => r.client_id));
  } else if (state.last_error && /token was refused/.test(state.last_error)) {
    showSync('Task changes wait: ' + state.last_error, false, 'token');
  } else if (status.dataset.kind === 'refused' || status.dataset.kind === 'token') {
    showSync('');
  }
}

function showSync(message, dismissable = false, kind = 'change') {
  const status = get('sync-status');
  const before = status.hidden + '|' + get('sync-text').textContent;
  get('sync-text').textContent = message;
  get('sync-dismiss').hidden = !dismissable;
  status.dataset.kind = message ? kind : '';
  status.hidden = !message;
  if (before !== status.hidden + '|' + message) sizeDesktop();
}

get('sync-dismiss').onclick = async () => {
  let ids = [];
  try { ids = JSON.parse(get('sync-status').dataset.ids || '[]'); } catch {}
  for (const id of ids) {
    await desktop.invoke('discard_change', {clientId: id}).catch(error => console.warn('discard_change', error));
    refusalResent.delete(id);
  }
  showSync('');
  void refreshSyncState();
};

// Once a second, from the tick: a pull every 5 minutes, the schedule every 15, and both right after a wake
// (the wall clock jumped while the awake clock did not tick).
function syncTick(now) {
  const woke = lastWallTick && now - lastWallTick > 90000;
  lastWallTick = now;
  if (woke || now - lastPullAt > PULL_EVERY_MS) void pullNiyyah();
  if (woke || now - optionsLoadedAt > OPTIONS_EVERY_MS) {
    optionsLoadedAt = now; // one try per period, even when it fails
    void loadNiyyahOptions(true, true);
  }
}

// ---- Stay on track: the schedule block now / next, and today's Small Domino. ------------------------------
function renderPlan() {
  const now = new Date();
  planMinute = Math.floor(now.getTime() / 60000);
  const lines = scheduleLines(scheduleNow(schedule, now.getHours() * 60 + now.getMinutes()));
  const domino = dominoOf(tasks, localDay(now.getTime()));
  // The domino line is a nudge: hidden while it is already the task being timed or focused.
  const showDomino = Boolean(domino) && domino.startedAt == null && focus?.taskId !== domino.id;
  const key = [lines.now, lines.next, showDomino && domino.name].join('|');
  if (key === planKey) return;
  planKey = key;
  get('plan-now').textContent = lines.now;
  get('plan-now').hidden = !lines.now;
  get('plan-next').textContent = lines.next;
  get('plan-next').hidden = !lines.next;
  get('domino-line').hidden = !showDomino;
  get('domino-name').textContent = showDomino ? domino.name : '';
  get('domino-name').title = showDomino ? 'Today’s Small Domino: ' + domino.name : '';
  get('domino-start').setAttribute('aria-label', showDomino ? 'Start focus on today’s Small Domino, ' + domino.name : 'Start focus');
  get('plan-strip').hidden = !lines.now && !lines.next && !showDomino;
  sizeDesktop();
}

function toggleDomino(task) {
  const today = localDay(Date.now());
  const was = isDomino(task, today);
  tasks = pinDomino(tasks, task.id, today);
  shortcutOrder = undefined;
  update();
  get('announcement').textContent = was ? task.name + ' is no longer today’s Small Domino.' : task.name + ' is today’s Small Domino. It stays first.';
  findRow(task.id)?.querySelector('.drag-handle')?.focus();
}

// One click: focus on the Small Domino. With a focus on another task it asks to switch (as a row does); with a
// main window used before, it starts on that window at once; otherwise the row's window picker opens.
get('domino-start').onclick = () => {
  const domino = dominoOf(tasks, localDay(Date.now()));
  if (!domino || modalOpen()) return;
  show(true);
  if (focus && focus.taskId !== domino.id) openSwitch(domino);
  else if (focus) pauseFocus(false);
  else if (focusTarget?.app) startFocus(domino, {primary: focusTarget, allowed: [], mode: 'up', minutes: 0});
  else void togglePicker(domino);
};

// First run: say what each permission is for, once, before it is asked for.
function showWelcome() {
  let seen = false;
  try { seen = localStorage.getItem('niyyah-focus-welcomed') === '1'; } catch {}
  if (seen || modalOpen() || !desktop) return;
  get('welcome').showModal();
  sizeDesktop();
}
get('welcome-ok').onclick = () => {
  try { localStorage.setItem('niyyah-focus-welcomed', '1'); } catch {}
  get('welcome').close();
};

async function initialize() {
  applyAvail();
  await loadTasks();
  await loadFocus();
  render();
  if (desktop) window.addEventListener('desktop-tick', event => tick(event.detail));
  else { tick(); setInterval(tick, 1000); }
  const initialPin = setPinned(pinned);
  if (desktop) {
    syncBrowserPreference();
    for (const [action, binding] of Object.entries(bindings)) {
      registerShortcut(action, binding).catch(() => false).then(registered => {
        if (!registered) get('shortcut-status').textContent = 'Some shortcuts are only available while Niyyah Capture is focused.';
      });
    }
    window.addEventListener('desktop-show', () => {
      show(true);
      showWelcome();
      sizeDesktop();
      if (Date.now() - lastPullAt > 15000) void pullNiyyah();
    });
    window.addEventListener('desktop-hidden', () => { panelOpen = false; collapse(); });
    const observer = new ResizeObserver(() => { sizeDesktop(); });
    observer.observe(get('widget'));
    observer.observe(voice);
    observer.observe(settings);
    observer.observe(get('welcome'));
    window.addEventListener('desktop-checkin', () => checkIn());
    Promise.all([initialPin, sizeDesktop()]);
  }
  scheduleCheckIn();
  if (desktop) {
    optionsLoadedAt = Date.now(); // the 15-minute refresh counts from this first try, even if it fails offline
    void loadNiyyahOptions(false, true);
    void pullNiyyah();
  }
}
void initialize();
