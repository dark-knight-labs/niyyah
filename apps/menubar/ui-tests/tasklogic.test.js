'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../ui/tasklogic.js');

test('webLink accepts only plain http(s) links', () => {
  assert.equal(T.webLink('https://example.com/a b'), 'https://example.com/a%20b');
  assert.equal(T.webLink('http://localhost:8080'), 'http://localhost:8080/');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'ftp://h/x', 'mailto:a@b.c',
    'https://user@example.com', 'https://user:pw@example.com', 'example.com', '', 'not a url', undefined, null]) {
    assert.equal(T.webLink(bad), '', String(bad));
  }
});

test('formatStamp: m:ss then h:mm:ss', () => {
  assert.equal(T.formatStamp(0), '0:00');
  assert.equal(T.formatStamp(999), '0:00');
  assert.equal(T.formatStamp(61000), '1:01');
  assert.equal(T.formatStamp(3599000), '59:59');
  assert.equal(T.formatStamp(3600000), '1:00:00');
  assert.equal(T.formatStamp(3 * 3600000 + 7 * 60000 + 9000), '3:07:09');
  assert.equal(T.formatStamp(undefined), '0:00');
  assert.equal(T.formatStamp(-5), '0:00');
});

test('creditDelta: desktop clock counts any positive step, browser clock drops gaps over 2.5 s', () => {
  assert.equal(T.creditDelta(1000, 2000, true), 1000);
  assert.equal(T.creditDelta(1000, 61000, true), 60000);
  assert.equal(T.creditDelta(1000, 61000, false), 0);
  assert.equal(T.creditDelta(1000, 3500, false), 2500);
  assert.equal(T.creditDelta(2000, 2000, true), 0);
  assert.equal(T.creditDelta(3000, 2000, true), 0);
  assert.equal(T.creditDelta(NaN, 2000, true), 0);
  assert.equal(T.creditDelta(1000, undefined, true), 0);
});

test('addTracked accumulates onto the saved total', () => {
  assert.equal(T.addTracked({trackedMs: 12000}, 0, 1000, true), 13000);
  assert.equal(T.addTracked({}, 0, 1000, true), 1000);
  assert.equal(T.addTracked({trackedMs: 5}, 1000, 900, true), 5);
});

test('isDueSoon: inside the last three hours only, never for done or undated tasks', () => {
  const now = 1_000_000_000;
  const h = 3600000;
  assert.equal(T.isDueSoon({deadlineAt: now + 2 * h}, now), true);
  assert.equal(T.isDueSoon({deadlineAt: now + 3 * h}, now), true);
  assert.equal(T.isDueSoon({deadlineAt: now + 3 * h + 1}, now), false);
  assert.equal(T.isDueSoon({deadlineAt: now}, now), true);
  assert.equal(T.isDueSoon({deadlineAt: now - 1}, now), false);
  assert.equal(T.isDueSoon({deadlineAt: now + h, done: true}, now), false);
  assert.equal(T.isDueSoon({deadlineAt: null}, now), false);
  assert.equal(T.isDueSoon({}, now), false);
  assert.equal(T.isDueSoon(undefined, now), false);
});

test('moveTask: any open task moves, the running one too; done tasks never move and are never a target', () => {
  const list = [{id: 'run', startedAt: 1}, {id: 'a'}, {id: 'b'}, {id: 'c'}, {id: 'd1', done: true}];
  const ids = l => l.map(t => t.id).join();
  assert.equal(ids(T.moveTask(list, 'c', 'a')), 'run,c,a,b,d1', 'before the target');
  assert.equal(ids(T.moveTask(list, 'a', 'c', true)), 'run,b,c,a,d1', 'after the target');
  assert.equal(ids(T.moveTask(list, 'run', 'b', true)), 'a,b,run,c,d1', 'the running task moves');
  assert.equal(ids(T.moveTask(list, 'a', 'run')), 'a,run,b,c,d1', 'and can be displaced');
  assert.equal(T.moveTask(list, 'a', 'zzz'), list);
  assert.equal(T.moveTask(list, 'a', 'a'), list);
  assert.equal(T.moveTask(list, 'a', 'b'), list, 'already right before b: nothing changes');
  assert.equal(T.moveTask(list, 'd1', 'a'), list, 'a done task does not move');
  assert.equal(T.moveTask(list, 'a', 'd1'), list, 'a done task is not a target');
  assert.equal(ids(list), 'run,a,b,c,d1', 'input is not mutated');
  assert.equal(T.moveTask(list, 'run', 'b', true).find(t => t.id === 'run').startedAt, 1, 'moving does not touch the timer');
});

test('moveBy: one place up or down among open tasks, for 2..N tasks, done tasks stay below', () => {
  const ids = l => l.map(t => t.id).join();
  for (let n = 2; n <= 7; n++) {
    let list = Array.from({length: n}, (_, i) => ({id: 'o' + i}));
    list.splice(1, 0, {id: 'done', done: true}); // a done task in between is skipped over
    const first = list[0].id;
    assert.equal(T.moveBy(list, first, -1), list, 'first cannot go up');
    for (let step = 1; step < n; step++) {
      list = T.moveBy(list, first, 1);
      assert.equal(list.filter(t => !t.done).findIndex(t => t.id === first), step, `n=${n} step=${step}`);
    }
    assert.equal(T.moveBy(list, first, 1), list, 'last cannot go down');
    assert.equal(list.length, n + 1);
    assert.equal(new Set(list.map(t => t.id)).size, n + 1, 'no task lost or duplicated: ' + ids(list));
  }
  assert.equal(T.moveBy([{id: 'a'}], 'zzz', 1).length, 1);
});

test('visibleTasks: every open task in the owner order, done tasks only fill up to the limit', () => {
  const open = n => Array.from({length: n}, (_, i) => ({id: 'o' + i}));
  const done = n => Array.from({length: n}, (_, i) => ({id: 'd' + i, done: true}));
  assert.equal(T.visibleTasks([...done(3), ...open(2)], 5).map(t => t.id).join(), 'o0,o1,d0,d1,d2');
  assert.equal(T.visibleTasks([...open(8), ...done(3)], 5).length, 8, 'open tasks are never hidden');
  assert.equal(T.visibleTasks([...open(4), ...done(3)], 5).map(t => t.id).join(), 'o0,o1,o2,o3,d0');
});

const task = {id: 't1', name: 'Write the report'};
const safari = {app: 'Safari', bundleId: 'com.apple.Safari', title: 'Quarterly report'};
const notes = {app: 'Notes', bundleId: 'com.apple.Notes', title: 'Outline'};
const slack = {app: 'Slack', bundleId: 'com.tinyspeck', title: ''};

test('session: count-up and countdown', () => {
  const up = T.newSession(task, safari, [], 'up', 25, 1000);
  assert.equal(up.durationMs, 0);
  assert.equal(T.focusTick(up, 5000).elapsedMs, 5000);
  assert.equal(T.focusFinished(T.focusTick(up, 9e9)), false);
  const down = T.newSession(task, safari, [], 'down', 25, 1000);
  assert.deepEqual(T.clockShown(0, T.focusTick(down, 60000)), {ms: 24 * 60000, left: true});
  assert.equal(T.focusFinished(T.focusTick(down, 25 * 60000)), true);
  assert.equal(T.clockShown(0, T.focusTick(down, 99 * 60000)).ms, 0);
});

test('session: elapsed is EARNED time (primary and allowed), away time is counted apart, pause freezes both', () => {
  let s = T.newSession(task, safari, [notes], 'up', 0, 0);
  s = T.focusTick(s, 3000);                       // primary
  s = T.focusTick(T.focusState(s, 'allowed'), 4000);   // secondary: still the session, not away
  s = T.focusTick(T.focusState(s, 'away'), 2000); // other window: not earned
  s = T.focusTick(T.focusState(s, 'primary'), 1000);
  assert.deepEqual([s.elapsedMs, s.awayMs, s.awayCount], [8000, 2000, 1]);
  assert.equal(T.focusState(s, 'primary'), s, 'same state is a no-op');
  const paused = T.focusPause(s, true);
  assert.equal(T.focusTick(paused, 5000), paused);
  assert.equal(T.focusTick(T.focusPause(paused, false), 5000).elapsedMs, 13000);
  assert.equal(T.focusTick(s, 0), s);
  assert.equal(T.focusTick(s, -5), s);
  const lost = T.focusState(s, 'lost');
  assert.equal(lost.awayCount, 2, 'a closed primary counts as an away event');
  assert.equal(T.focusTick(lost, 700).elapsedMs, 8000, 'a lost window earns nothing');
});

test('single clock: the task earns exactly what its session earns, in every state, and every surface shows that number', () => {
  // A random walk through states with random deltas: after every step the task's tracked time equals what it
  // had before the session plus the session's earned time, and row/banner/glance/tray text are one string.
  let seed = 42;
  const rand = n => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
  for (const mode of ['up', 'down']) {
    const before = 62000;
    let tracked = before;
    let s = T.newSession(task, safari, [notes], mode, 240, 0);
    for (let i = 0; i < 2000; i++) {
      const move = rand(10);
      if (move === 0) s = T.focusPause(s, !s.paused);
      else if (move === 1) s = T.focusState(s, ['primary', 'allowed', 'away', 'lost'][rand(4)]);
      const out = T.creditTick(tracked, s, rand(2500));
      tracked = out.trackedMs; s = out.session;
      assert.equal(tracked, before + s.elapsedMs, `step ${i}: task and session drifted`);
      const shown = T.clockShown(tracked, s);
      const row = T.clockLabel(tracked, s);
      const tray = T.trayTitle({trackedMs: tracked}, s);
      assert.equal(row, T.formatStamp(shown.ms) + (mode === 'down' ? ' left' : ''));
      assert.equal(tray, T.formatStamp(shown.ms), 'the menu bar shows the same digits');
      assert.equal(/^[0-9:]{0,8}$/.test(tray), true);
      if (mode === 'up') assert.equal(shown.ms, tracked);
      else assert.equal(shown.ms, Math.max(0, s.durationMs - s.elapsedMs));
    }
    assert.ok(s.awayMs > 0 && s.elapsedMs > 0);
  }
});

test('creditTick: paused and away earn nothing, a task without a session earns everything, bad deltas earn nothing', () => {
  const s = T.newSession(task, safari, [], 'up', 0, 0);
  assert.equal(T.creditTick(1000, null, 500).trackedMs, 1500);
  assert.equal(T.creditTick(1000, s, 500).trackedMs, 1500);
  assert.equal(T.creditTick(1000, T.focusPause(s, true), 500).trackedMs, 1000);
  assert.equal(T.creditTick(1000, T.focusState(s, 'away'), 500).trackedMs, 1000);
  assert.equal(T.creditTick(1000, T.focusState(s, 'away'), 500).session.awayMs, 500);
  assert.equal(T.creditTick(1000, T.focusState(s, 'allowed'), 500).trackedMs, 1500);
  for (const bad of [0, -5, NaN, undefined]) assert.equal(T.creditTick(1000, s, bad).trackedMs, 1000);
  assert.equal(T.creditTick(undefined, null, 5).trackedMs, 5);
});

test('controlFor: one play/pause control, the same for the row and the banner', () => {
  const s = T.newSession(task, safari, [], 'up', 0, 0);
  assert.deepEqual(T.controlFor(task, s), {action: 'pause', icon: 'pause', label: 'Pause focus'});
  assert.deepEqual(T.controlFor(task, T.focusState(s, 'away')), {action: 'pause', icon: 'pause', label: 'Pause focus'}, 'away but running');
  assert.deepEqual(T.controlFor(task, T.focusPause(s, true)), {action: 'resume', icon: 'play', label: 'Resume focus'});
  assert.equal(T.controlFor({id: 'other'}, s).action, 'switch', 'never a silent no-op');
  assert.equal(T.controlFor({id: 'other', startedAt: 5}, null).action, 'pause', 'a plain timer can be paused from its row');
  assert.equal(T.controlFor({id: 'other'}, null).action, 'start');
});

test('normalize: loaded state is made consistent', () => {
  const s = T.newSession(task, safari, [], 'up', 0, 0);
  // Found on a real Mac: a session that is not paused while its task is not running.
  let out = T.normalize([{id: 't1', name: 'x'}, {id: 'b'}], s);
  assert.ok(out.tasks[0].startedAt != null && out.session === s && !out.dropped);
  // Another task running under a live session: the session wins.
  out = T.normalize([{id: 't1'}, {id: 'b', startedAt: 9}], s);
  assert.deepEqual(out.tasks.map(t => t.startedAt != null), [true, false]);
  // Paused session: nothing runs.
  out = T.normalize([{id: 't1', startedAt: 3}, {id: 'b', startedAt: 9}], T.focusPause(s, true));
  assert.deepEqual(out.tasks.map(t => t.startedAt != null), [false, false]);
  // The session's task is gone or done: the session is dropped (and returned for the log).
  out = T.normalize([{id: 't1', done: true, startedAt: 3}], s);
  assert.ok(out.session === null && out.dropped === s && out.tasks[0].startedAt == null);
  out = T.normalize([{id: 'zzz'}], s);
  assert.ok(out.session === null && out.dropped === s);
  // No session: at most one running task; untouched objects keep their identity.
  const tasks = [{id: 'a', startedAt: 1}, {id: 'b', startedAt: 2}, {id: 'c'}];
  out = T.normalize(tasks, null);
  assert.deepEqual(out.tasks.map(t => t.startedAt != null), [true, false, false]);
  assert.ok(out.tasks[0] === tasks[0] && out.tasks[2] === tasks[2]);
});

test('taskEarns: the task is credited on primary and allowed windows only', () => {
  const s = T.newSession(task, safari, [notes], 'up', 0, 0);
  assert.equal(T.taskEarns(null), true, 'no session: the task timer is its own business');
  assert.equal(T.taskEarns(s), true);
  assert.equal(T.taskEarns(T.focusState(s, 'allowed')), true);
  assert.equal(T.taskEarns(T.focusState(s, 'away')), false);
  assert.equal(T.taskEarns(T.focusState(s, 'lost')), false);
  assert.equal(T.taskEarns(T.focusPause(s, true)), false);
});

test('setPrimary: one click; the old primary becomes allowed, so going back and forth is quiet', () => {
  let s = T.newSession(task, safari, [notes], 'up', 0, 0);
  s = T.setPrimary(s, notes);
  assert.deepEqual([s.primary.app, s.allowed.map(w => w.app)], ['Notes', ['Safari']]);
  assert.equal(s.state, 'primary');
  s = T.setPrimary(s, slack);
  assert.deepEqual([s.primary.app, s.allowed.map(w => w.app).sort()], ['Slack', ['Notes', 'Safari']]);
  assert.equal(T.setPrimary(s, slack), s, 'already primary');
});

test('toggleAllowed: add, remove, never the primary', () => {
  let s = T.newSession(task, safari, [], 'up', 0, 0);
  s = T.toggleAllowed(s, notes);
  assert.deepEqual(s.allowed.map(w => w.app), ['Notes']);
  s = T.toggleAllowed(s, notes);
  assert.deepEqual(s.allowed, []);
  assert.equal(T.toggleAllowed(s, safari), s, 'the primary is not an allowed window');
  assert.deepEqual(T.newSession(task, safari, [safari, notes], 'up', 0, 0).allowed.map(w => w.app), ['Notes'], 'primary is dropped from allowed at start');
});

test('windowRows: primary first, then allowed, then the other open windows; vanished ones are closed', () => {
  const s = T.newSession(task, safari, [notes], 'up', 0, 0);
  const listed = [
    {app: 'Safari', bundle_id: 'com.apple.Safari', title: 'Quarterly report'},
    {app: 'Slack', bundle_id: 'com.tinyspeck', title: ''},
  ];
  const rows = T.windowRows(s, listed);
  assert.deepEqual(rows.map(r => [r.app, r.kind, r.closed]), [['Safari', 'primary', false], ['Notes', 'allowed', true], ['Slack', 'other', false]]);
});

test('state mapping: primary, allowed, other -> tray and popup', () => {
  assert.deepEqual(T.presentFor('primary', false), {tray: 'off', shake: false});
  assert.deepEqual(T.presentFor('allowed', false), {tray: 'tint', shake: false});
  assert.deepEqual(T.presentFor('away', false), {tray: 'blink', shake: true});
  assert.deepEqual(T.presentFor('lost', false), {tray: 'blink', shake: true});
});

test('Reduce Motion: static highlights only, no blink, no shake', () => {
  for (const state of ['primary', 'allowed', 'away', 'lost']) {
    const p = T.presentFor(state, true);
    assert.notEqual(p.tray, 'blink', state);
    assert.equal(p.shake, false, state);
  }
  assert.equal(T.presentFor('away', true).tray, 'steady');
  assert.equal(T.presentFor('allowed', true).tray, 'tint');
});

test('record: countdown capped at its length; window names only in the local fields', () => {
  let s = T.newSession(task, safari, [notes], 'down', 1, 100);
  s = T.focusTick(s, 61000);
  const rec = T.focusRecord(s, 200);
  assert.deepEqual(rec, {
    task_id: 't1', client_id: 't1', task: 'Write the report', app: 'Safari', window: 'Quarterly report', allowed_count: 1,
    mode: 'down', started_at: 100, ended_at: 200, duration_ms: 60000, away_ms: 0, away_count: 0, completed: true,
  });
  assert.equal(T.focusRecord(T.newSession(task, slack, [], 'up', 0, 1), 2).window, null);
});

test('no window name leaves the Mac: syncable record and capture payload carry none', () => {
  let s = T.newSession(task, safari, [notes], 'up', 0, 0);
  s = T.focusTick(s, 5000);
  // A task as the panel keeps it, with every local-only field a focus can leave on it.
  const local = {...task, link: 'https://example.com/a', trackedMs: 5000, startedAt: 1, domino: '2026-12-11',
    primary: safari, allowed: [notes], session: s, sync: {name: 'x'}};
  const wire = JSON.stringify([T.syncable(T.focusRecord(s, 9)), T.captureFor(task.name, 'kahf', ['dns'], task.id)]);
  for (const secret of ['Safari', 'Quarterly report', 'Notes', 'Outline', 'com.apple', 'window', '"app"', 'title', 'bundle']) {
    assert.equal(wire.includes(secret), false, secret + ' leaked: ' + wire);
  }
  // What the sync sends (a capture with extras, a task change) carries no focus data at all, not even counts.
  const synced = JSON.stringify([T.captureFor(local.name, 'kahf', [], local.id, local, 10),
    T.changeFor(T.syncView({...local, startedAt: undefined}), local, 10)]);
  for (const secret of ['Safari', 'Quarterly report', 'Notes', 'Outline', 'com.apple', 'window', '"app"', 'title', 'bundle',
    'domino', 'session', 'primary', 'allowed', 'sync', 'away']) {
    assert.equal(synced.includes(secret), false, secret + ' leaked: ' + synced);
  }
  assert.ok(wire.includes('Write the report') && wire.includes('duration_ms'));
});

test('trayTitle: only a timer while a session runs, never a window title or task text', () => {
  let s = T.newSession({id: 't1', name: 'Secret client work'}, {app: 'Safari', bundleId: 'b', title: 'chorki.net invalid response'}, [], 'up', 0, 0);
  const t = {id: 't1', name: 'Secret client work', trackedMs: 754000};
  assert.equal(T.trayTitle(t, s), '12:34');
  assert.equal(T.trayTitle(t, T.focusState(s, 'away')), '12:34', 'the nudge is the icon, not text');
  assert.equal(T.trayTitle(t, null), '12:34', 'a task timed without a focus shows its clock too');
  assert.equal(T.trayTitle(null, null), '');
  const down = T.focusTick(T.newSession(task, safari, [], 'down', 25, 0), 60000);
  assert.equal(T.trayTitle(t, down), '24:00', 'countdown: the time left');
  assert.equal(/chorki|Secret|Safari/.test(T.trayTitle(t, s)), false);
});

test('readFocusOptions: one primary, allowed never includes it, minutes clamped, countdown only when asked', () => {
  const windows = [
    {app: 'Safari', bundle_id: 'com.apple.Safari', title: 'Quarterly report'},
    {app: 'Notes', bundle_id: 'com.apple.Notes', title: 'Outline'},
    {app: 'Slack', bundle_id: 'com.tinyspeck', title: ''},
  ];
  const o = T.readFocusOptions(windows, 0, [0, 1, 1, 2, 9, -1], 'down', 500);
  assert.deepEqual(o.primary, {app: 'Safari', bundleId: 'com.apple.Safari', title: 'Quarterly report'});
  assert.deepEqual(o.allowed.map(w => w.app), ['Notes', 'Slack'], 'no primary, no duplicates, no out-of-range');
  assert.deepEqual([o.mode, o.minutes], ['down', 240]);
  assert.deepEqual([T.readFocusOptions(windows, 1, [], 'up', 5).mode, T.readFocusOptions(windows, 1, [], 'up', 5).minutes], ['up', 0]);
  assert.equal(T.readFocusOptions(windows, 0, [], 'down', 'x').minutes, 25, 'a bad number falls back to 25');
  assert.equal(T.readFocusOptions(windows, 7, [], 'up', 1), null, 'no valid primary, no focus');
  assert.equal(T.readFocusOptions([], 0, [], 'up', 1), null);
});

// ---- Two-way sync ----------------------------------------------------------------------------------------

const ID = '3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11';

test('captureFor with a task sends its extras; a running timer is "banked so far, running since now"', () => {
  const t = {id: ID, name: 'Call', link: 'https://example.com/a', deadlineAt: 1764610200000, trackedMs: 90999, startedAt: 5};
  assert.deepEqual(T.captureFor('Call', 'kahf', ['dns', 'dns'], ID, t, 1000), {
    text: 'Call', stream: 'kahf', products: ['dns'], client_id: ID, link: 'https://example.com/a',
    deadline_at_ms: 1764610200000, tracked_ms: 90999, timer_started_at_ms: 1000, done: false,
  });
  const idle = T.captureFor('Call', 'kahf', [], ID, {id: ID, name: 'Call', link: 'javascript:alert(1)'}, 1000);
  assert.deepEqual([idle.link, idle.deadline_at_ms, idle.tracked_ms, idle.timer_started_at_ms], [null, null, 0, null]);
  assert.deepEqual(T.captureFor('Call', 'kahf', [], ID), {text: 'Call', stream: 'kahf', products: [], client_id: ID}, 'no task: the plain capture');
  const doneRunning = T.taskExtras({done: true, startedAt: 5, trackedMs: 1}, 9);
  assert.equal(doneRunning.timer_started_at_ms, null, 'a done task never sends a running timer');
  assert.equal(doneRunning.done, true, 'ticked before it was filed: born done');
});

test('changeFor: only what changed; timer state goes out on start, stop and done; tracked time alone never does', () => {
  const t = {id: ID, name: 'Call', done: false, link: null, deadlineAt: null, trackedMs: 1000};
  const base = T.syncView(t);
  assert.equal(T.changeFor(base, {...t, trackedMs: 99000}, 5), null, 'a ticking clock is not a change');
  assert.equal(T.changeFor(undefined, t, 5), null, 'no baseline: nothing is guessed');
  assert.deepEqual(T.changeFor(base, {...t, name: 'Call the bank'}, 5), {text: 'Call the bank'});
  assert.equal(T.changeFor(base, {...t, name: '  '}, 5), null, 'an empty name is never sent');
  assert.deepEqual(T.changeFor(base, {...t, link: 'https://example.com/x', deadlineAt: 7}, 5), {link: 'https://example.com/x', deadline_at_ms: 7});
  assert.deepEqual(T.changeFor(base, {...t, startedAt: 3, trackedMs: 61500}, 5000), {tracked_ms: 61500, timer_started_at_ms: 5000}, 'start');
  const running = T.syncView({...t, startedAt: 3});
  assert.deepEqual(T.changeFor(running, {...t, trackedMs: 62000}, 6000), {tracked_ms: 62000, timer_started_at_ms: null}, 'pause or stop');
  assert.deepEqual(T.changeFor(running, {...t, done: true, trackedMs: 63000}, 7000), {done: true, tracked_ms: 63000, timer_started_at_ms: null}, 'done stops it');
  assert.deepEqual(T.changeFor(T.syncView({...t, done: true}), t, 8), {done: false, tracked_ms: 1000, timer_started_at_ms: null}, 'reopen');
  assert.deepEqual(T.changeFor(T.syncView({...t, link: 'https://a.example/'}), t, 8), {link: null}, 'a removed link is cleared');
  assert.deepEqual(T.changeFor(base, {...t, deadlineAt: -5}, 8), null, 'a pre-1970 deadline is no deadline, never sent');
  const full = T.changeFor({}, {...t, link: 'https://example.com/a'}, 9);
  assert.deepEqual(full, {text: 'Call', done: false, link: 'https://example.com/a', tracked_ms: 1000, timer_started_at_ms: null},
    'an empty baseline resends the whole state (after a refusal)');
});

const remoteTask = extra => ({client_id: ID, text: 'Call', status: 'open', done: false, link: null, deadline_at: null,
  tracked_seconds: 1, timer_started_at: null, stream: 'kahf', ...extra});

test('mergeRemote: web edits land, and the merged task will not echo them back', () => {
  const t = {id: ID, name: 'Call', done: false, link: null, deadlineAt: null, trackedMs: 1000, filed: true};
  t.sync = T.syncView(t);
  const other = {id: 'b', name: 'Other', done: false};
  const out = T.mergeRemote([t, other], [remoteTask({text: 'Call the bank', link: 'https://example.com/w', deadline_at: '2026-12-01T11:30:00Z', tracked_seconds: 600})], {now: 0});
  assert.equal(out.changed, true);
  const m = out.tasks.find(x => x.id === ID);
  assert.deepEqual([m.name, m.link, m.deadlineAt, m.trackedMs], ['Call the bank', 'https://example.com/w', Date.parse('2026-12-01T11:30:00Z'), 600000]);
  assert.equal(T.changeFor(m.sync, m, 1), null, 'no echo');
  assert.equal(out.tasks[1], other, 'untouched tasks are the same objects');
  assert.deepEqual(out.fixes, []);
  const again = T.mergeRemote(out.tasks, [remoteTask({text: 'Call the bank', link: 'https://example.com/w', deadline_at: '2026-12-01T11:30:00Z', tracked_seconds: 600})], {now: 0});
  assert.equal(again.changed, false);
  assert.equal(again.tasks, out.tasks, 'nothing new: the same array');
});

test('mergeRemote: a ticking local timer and a focused task keep their clock and done state', () => {
  const running = {id: ID, name: 'Call', done: false, trackedMs: 50000, startedAt: 1, filed: true};
  running.sync = T.syncView(running);
  const out = T.mergeRemote([running], [remoteTask({text: 'Renamed', done: true, status: 'done', tracked_seconds: 3})], {now: 0});
  const m = out.tasks[0];
  assert.deepEqual([m.name, m.done, m.trackedMs, m.startedAt], ['Renamed', false, 50000, 1]);
  const paused = {id: ID, name: 'Call', done: false, trackedMs: 50000, filed: true};
  const f = T.mergeRemote([paused], [remoteTask({done: true, tracked_seconds: 3})], {now: 0, focusId: ID}).tasks[0];
  assert.deepEqual([f.done, f.trackedMs], [false, 50000], 'a paused focus is not finished from the web');
});

test('mergeRemote: unsent local changes win; done moves down, reopen moves up; small clock noise is ignored', () => {
  const a = {id: ID, name: 'Local name', done: false, trackedMs: 1000};
  assert.equal(T.mergeRemote([a], [remoteTask({text: 'Web name'})], {skip: new Set([ID])}).changed, false);
  const b = {id: 'b', name: 'B', done: false};
  const done = T.mergeRemote([a, b], [remoteTask({done: true, status: 'done', tracked_seconds: 1})], {now: 0}).tasks;
  assert.deepEqual(done.map(x => x.id), ['b', ID]);
  assert.equal(done[1].trackedMs, 1000, 'under a second apart: the local value stays');
  const reopened = T.mergeRemote([b, {...a, done: true}], [remoteTask({done: false})], {now: 0}).tasks;
  assert.deepEqual(reopened.map(x => [x.id, x.done]), [['b', false], [ID, false]]);
});

test('mergeRemote: a stale running timer in Niyyah is stopped; a lost open task comes back; done ones and strangers do not', () => {
  const stopped = {id: ID, name: 'Call', done: false, trackedMs: 7000};
  const out = T.mergeRemote([stopped], [remoteTask({tracked_seconds: 7, timer_started_at: '2026-12-01T09:00:00Z'})], {now: Date.parse('2026-12-01T10:00:00Z')});
  assert.deepEqual(out.fixes, [{id: ID, change: {tracked_ms: 7000, timer_started_at_ms: null}}]);
  assert.equal(out.tasks[0].trackedMs, 7000, 'the hour since is not credited');
  const back = T.mergeRemote([], [remoteTask({text: 'Lost', tracked_seconds: 30}), remoteTask({client_id: 'x', done: true, status: 'done'}),
    remoteTask({client_id: 'y', text: ''}), {nonsense: true}, null], {now: 0});
  assert.deepEqual(back.tasks.map(x => [x.id, x.name, x.trackedMs, x.filed]), [[ID, 'Lost', 30000, true]]);
  assert.equal(T.mergeRemote([], 'junk').changed, false);
});

// ---- Stay on track ------------------------------------------------------------------------------------------

const day = [
  {block: 'OT', start: '06:00', end: '10:00', what: 'Deep work'},
  {block: 'DW', start: '10:00', end: '11:30', what: 'Admin'},
  {block: 'FJ', start: 'fajr', end: '06:00', what: 'Prayer'},
  {block: 'SL', start: '22:30', end: '05:30', what: 'Sleep'},
];

test('scheduleNow: the block now with minutes left, the next one; prayer-name slots skipped; midnight wraps', () => {
  assert.deepEqual(T.scheduleLines(T.scheduleNow(day, 9 * 60 + 18)), {now: 'NOW · OT — Deep work · 42m left', next: 'NEXT · DW — Admin · in 42m'});
  const gap = T.scheduleNow(day, 12 * 60);
  assert.equal(gap.now, null, 'no block at noon');
  assert.equal(T.scheduleLines(gap).next, 'NEXT · SL — Sleep · in 10h 30m');
  assert.equal(T.scheduleLines(T.scheduleNow(day, 23 * 60)).now, 'NOW · SL — Sleep · 6h 30m left');
  assert.equal(T.scheduleLines(T.scheduleNow(day, 2 * 60)).now, 'NOW · SL — Sleep · 3h 30m left', 'after midnight');
  assert.equal(T.scheduleLines(T.scheduleNow(day, 2 * 60)).next, 'NEXT · OT — Deep work · in 4h 00m');
  assert.deepEqual(T.scheduleLines(T.scheduleNow([], 600)), {now: '', next: ''}, 'nothing: the strip hides');
  assert.deepEqual(T.scheduleLines(T.scheduleNow('junk', 600)), {now: '', next: ''});
  assert.deepEqual(T.scheduleLines(T.scheduleNow([{start: '9:00', end: '9:30'}], 9 * 60 + 10)).now, 'NOW · Block · 20m left');
  for (const bad of ['24:00', '7', '07:60', 'asr', '', null]) assert.equal(T.clockMinutes(bad), null, String(bad));
});

test('Small Domino: one star a day, pinned first, never moved or jumped over; unstar; not for done tasks', () => {
  const today = '2026-12-11';
  const list = [{id: 'a', name: 'A'}, {id: 'b', name: 'B'}, {id: 'c', name: 'C'}, {id: 'd', name: 'D', done: true}];
  const pinned = T.pinDomino(list, 'c', today);
  assert.deepEqual(pinned.map(x => x.id), ['c', 'a', 'b', 'd']);
  assert.equal(T.dominoOf(pinned, today).id, 'c');
  const moved = T.pinDomino(pinned, 'b', today);
  assert.deepEqual(moved.map(x => [x.id, x.domino ?? null]), [['b', today], ['c', null], ['a', null], ['d', null]], 'one star only');
  assert.equal(T.moveTask(moved, 'b', 'a', true, today), moved, 'the domino does not move');
  assert.deepEqual(T.moveTask(moved, 'a', 'b', false, today).map(x => x.id), ['b', 'a', 'c', 'd'], 'nothing jumps above it');
  assert.equal(T.moveBy(moved, 'c', -1, today).map(x => x.id).join(), 'b,c,a,d', 'Alt+Up stops under it');
  assert.equal(T.dominoOf(T.pinDomino(moved, 'b', today), today), undefined, 'starring again takes the star off');
  assert.equal(T.pinDomino(list, 'd', today), list, 'a done task cannot be starred');
  assert.equal(T.isDomino(moved[0], '2026-12-12'), false, 'a star is for one day');
  assert.deepEqual(T.moveTask(moved, 'a', 'b', false, '2026-12-12').map(x => x.id), ['a', 'b', 'c', 'd'], 'yesterday\'s star pins nothing');
  assert.match(T.localDay(Date.UTC(2026, 11, 11, 12)), /^2026-12-1[01]$/);
  assert.equal(T.insertAt(moved, today), 1, 'a new task goes under the star');
  assert.equal(T.insertAt(list, today), 0);
  assert.equal(T.insertAt([], today), 0);
});
