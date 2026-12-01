# Integration contract

What anything outside the web app may depend on. Per-feature detail lives in [plugins.md](plugins.md), [export-format.md](export-format.md) and [capture-api.md](capture-api.md); this page says which kind of client uses which surface and what must stay stable.

| Kind of client | How it talks to core | Auth | Depends on |
| --- | --- | --- | --- |
| Web app | REST under `/api/v1` | Login and refresh tokens | Response types in `apps/web/src/lib`. Optional routes are discovered with `GET /plugins`. |
| Read-only export client (a sync or mirror job) | `GET /export` with `If-None-Match` | A read-only API bearer token | The versioned export JSON, including historical week labels. It does not import core code. |
| Backup and restore | `GET /export`, `POST /import` | Session for import; session or export token for export | The same export JSON. |
| Device capture client | `POST /vault/items`, `GET /capture/options`, `GET /capture/tasks`, `PATCH /capture/tasks/{client_id}` | A device token (scope in `capture-api.md`) | Request and response fields in `capture-api.md`. |
| In-process plugin | Routers mounted under `/api/v1` | `Depends(get_current_user)` | The `app.*` import surface in `plugins.md`. |
| Scheduled job with database access | Opens a session with `app.core.database.async_session` | None over HTTP | Table and model names it touches. |
| Calendar sources | iCalendar feed URLs, Google OAuth | The user's feed URL or OAuth credential | `app/services/calendar_events.py`, `app/services/google_calendar.py`. |

Rules:

- A change to a route, a response field, an export field or an imported name that one of these kinds uses is a contract change: update the matching doc, and run the plugin contract tests (`apps/api/tests/test_plugin_contract.py`).
- Weeks are counted from the user's `week_start` (Sunday by default; Monday is planned for Phase 2) in the user's zone. See [audit/week-boundaries.md](audit/week-boundaries.md). Clients that need a week label ask the API or call `rules.week_for(day, week_start)`; they never derive it themselves.
- Deployment-specific facts (which consumers a given installation runs, their hosts, schedules and tokens) belong in that installation's own documentation, not here.
