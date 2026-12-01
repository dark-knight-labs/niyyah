# Configurable planner weeks

**Default.** Sunday, exactly as before. A Monday default is planned for Phase 2 (owner decision Q7) and is not shipped yet: nobody's weeks move unless they save a week start.

**Setting.** `week_start` lives in the schedule's existing per-user JSON (`planner_schedule_settings.meta`). 0 to 6 mean Monday to Sunday; Settings has one select, "First day of the week". A missing key reads as Sunday in memory, with no backfill and no migration; the API's schedule response carries the key only once it is saved. A full schedule save from a client that does not send it keeps the stored choice.

**One definition for reads and writes.** Every planner route resolves the user's date, clock, zone and week start once per request (`_calendar` in `apps/api/app/api/v1/vault.py`: the schedule's `tz`, else the account zone, else UTC). The weekly log, objectives, pipelines, the objective, focus, move, to-habit and remove writes, the edit-window checks, the calendar-event routes and the capture patch all use it, so reads and writes agree whatever the setting. With the default this changes nothing for anyone whose zone is the server's zone. The web uses the same fallback chain (`apps/web/src/lib/calendar-prefs.ts`). `/vault/week` stays a rolling seven days ending today, because the habits panel looks one to six days back.

**Habits stay Monday to Sunday** until a week start is saved (`rules.habit_week_start`), as they have always counted. Once the user saves one, habit weeks follow it. So with the default, habit weeks (Monday) and the weekly log (Sunday) differ, as they do today.

**Labels.** `rules.week_for(day, week_start)` returns the range and the label: the ISO year and number of the Tuesday inside the range. Stored labels are never rewritten. `weekMonth` and the month filter read the label's ISO Thursday, as before.

**Existing rows.** With the default nothing is read differently. If a user later picks Monday, a focus or objective row written on a Sunday under the Sunday rule carries the next week's label (for example `2026-W50` written on Sunday 2026-12-06) and shows on the week of 2026-12-07. Rows written Monday to Saturday carry the same label under both rules. Nothing is rewritten.

**Tests.** `tests/test_audit_consistency.py` writes an objective, a focus and a finished focus for the default and for saved Monday, Sunday and Saturday starts on 2026-12-06 and 2026-12-28 to 2027-01-04, and at the Dhaka midnight (17:59:59 and 18:00:00 UTC on 2027-01-02), and asserts the stored label equals what the pages read; it also pins that habits stay Monday-based by default and follow a saved start. `apps/web/src/lib/calendar-prefs.test.ts` repeats the week-start table for the web.

**Still on the server zone.** Background code with no request (the CLI, the shadow-tree sync) and the legacy dashboard and tracker routes still read the server's `APP_TIMEZONE`. For a user whose schedule zone differs from it they can name a different day around midnight.

**Rollback.** Pin the prior core. It ignores `week_start`; the key stays in the JSON and an older full schedule save can drop it. Nothing else was written differently.
