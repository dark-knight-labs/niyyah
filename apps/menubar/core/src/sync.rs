//! Two-way task sync with Niyyah (`docs/capture-api.md`): changes the panel makes to a task it filed
//! (`PATCH /api/v1/capture/tasks/{client_id}`), and the device's own task list read back
//! (`GET /api/v1/capture/tasks`).
//!
//! - A change is a [`TaskChange`]: only text, done, link, deadline, tracked time and the running timer. There is
//!   no field for a window, an app, a bundle id or a focus session, so none of them can ever reach the server
//!   (a test pins it).
//! - Changes wait in `patches.json` (0600), one entry per task: a newer change for the same task is merged into
//!   the waiting one (newest value wins), which is the order the server's last-write-wins rule needs.
//! - The same rules as the capture queue: removed only when the server confirms it (2xx), or when the server
//!   says it has no such task (404: the task was never filed, or was deleted in Niyyah; the local task keeps
//!   every field). Network, 408/425/429 and 5xx back off; 401/403 keep the change and stop; another 4xx (422)
//!   parks it as refused for the user to see, until a newer change for that task replaces it.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::error::Error;
use crate::link::validate_web_link;
use crate::payload::{is_uuid, MAX_TEXT_CHARS};
use crate::queue::{backoff_secs, create_private_dir, write_private, write_private_atomic, EntryState};

pub const PATCHES_FILE: &str = "patches.json";
/// The server's upper bound for `tracked_seconds` (ten years).
pub const MAX_TRACKED_SECONDS: u64 = 315_360_000;

/// A field that may be absent (unchanged), `null` (clear it) or a value.
fn some_or_null<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Ok(Some(Option::<T>::deserialize(d)?))
}

/// What the panel changed on one task, in the panel's own units (epoch milliseconds). Absent = unchanged.
/// `link`, `deadline_at_ms` and `timer_started_at_ms` may be `null` (clear). Mapped to the wire in one place,
/// [`TaskChange::to_wire`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub done: Option<bool>,
    #[serde(default, deserialize_with = "some_or_null", skip_serializing_if = "Option::is_none")]
    pub link: Option<Option<String>>,
    #[serde(default, deserialize_with = "some_or_null", skip_serializing_if = "Option::is_none")]
    pub deadline_at_ms: Option<Option<i64>>,
    /// Banked time, excluding the running segment (the panel sends it as of the moment it sends the change).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracked_ms: Option<u64>,
    /// When the running segment started; `null` = no timer running.
    #[serde(default, deserialize_with = "some_or_null", skip_serializing_if = "Option::is_none")]
    pub timer_started_at_ms: Option<Option<i64>>,
}

impl TaskChange {
    pub fn is_empty(&self) -> bool {
        *self == TaskChange::default()
    }

    /// Trim and check. A bad value is refused here, before it is queued, so the server never sees it.
    pub fn validated(mut self) -> Result<Self, Error> {
        if let Some(text) = self.text.take() {
            let text = text.trim().to_string();
            if text.is_empty() {
                return Err(Error::EmptyText);
            }
            if text.chars().count() > MAX_TEXT_CHARS {
                return Err(Error::TextTooLong);
            }
            self.text = Some(text);
        }
        if let Some(Some(link)) = &self.link {
            let link = link.trim();
            if link.is_empty() {
                self.link = Some(None);
            } else {
                // Same rule as opening a link, and sent as parsed (percent-encoded): the server refuses raw spaces.
                let url = validate_web_link(link)?;
                if url.as_str().len() > 2048 {
                    return Err(Error::BadLink);
                }
                self.link = Some(Some(url.to_string()));
            }
        }
        for ms in [self.deadline_at_ms.flatten(), self.timer_started_at_ms.flatten()].into_iter().flatten() {
            iso_from_ms(ms).ok_or(Error::BadTime)?;
        }
        if self.tracked_ms.is_some_and(|ms| ms / 1000 > MAX_TRACKED_SECONDS) {
            return Err(Error::BadTime);
        }
        Ok(self)
    }

    /// Merge a newer change into this one: every field the newer one sets wins.
    pub fn merge(&mut self, newer: TaskChange) {
        let TaskChange { text, done, link, deadline_at_ms, tracked_ms, timer_started_at_ms } = newer;
        if text.is_some() {
            self.text = text;
        }
        if done.is_some() {
            self.done = done;
        }
        if link.is_some() {
            self.link = link;
        }
        if deadline_at_ms.is_some() {
            self.deadline_at_ms = deadline_at_ms;
        }
        if tracked_ms.is_some() {
            self.tracked_ms = tracked_ms;
        }
        if timer_started_at_ms.is_some() {
            self.timer_started_at_ms = timer_started_at_ms;
        }
    }

    /// The JSON body of `PATCH /api/v1/capture/tasks/{client_id}`: server names, seconds, ISO 8601 UTC instants.
    pub fn to_wire(&self) -> Map<String, Value> {
        let mut m = Map::new();
        if let Some(text) = &self.text {
            m.insert("text".into(), Value::from(text.as_str()));
        }
        if let Some(done) = self.done {
            m.insert("done".into(), Value::from(done));
        }
        if let Some(link) = &self.link {
            m.insert("link".into(), link.as_deref().map(Value::from).unwrap_or(Value::Null));
        }
        if let Some(at) = self.deadline_at_ms {
            m.insert("deadline_at".into(), at.and_then(iso_from_ms).map(Value::from).unwrap_or(Value::Null));
        }
        if let Some(ms) = self.tracked_ms {
            m.insert("tracked_seconds".into(), Value::from((ms / 1000).min(MAX_TRACKED_SECONDS)));
        }
        if let Some(at) = self.timer_started_at_ms {
            m.insert("timer_started_at".into(), at.and_then(iso_from_ms).map(Value::from).unwrap_or(Value::Null));
        }
        m
    }
}

/// Epoch milliseconds to an ISO 8601 UTC instant (`2026-12-01T17:30:00Z`), seconds precision. Years 1970 to 9999
/// only; anything else is `None` (a clock error, never sent).
pub fn iso_from_ms(ms: i64) -> Option<String> {
    if ms < 0 {
        return None;
    }
    let secs = ms / 1000;
    let days = secs / 86_400;
    let rem = secs % 86_400;
    // Howard Hinnant's civil_from_days, for days since 1970-01-01.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    if year > 9999 {
        return None;
    }
    Some(format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60))
}

/// One task of `GET /api/v1/capture/tasks`, as the panel merges it. Instants stay ISO strings (the web layer
/// parses them); unknown fields are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteTask {
    pub client_id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub deadline_at: Option<String>,
    #[serde(default)]
    pub tracked_seconds: u64,
    #[serde(default)]
    pub timer_started_at: Option<String>,
    #[serde(default)]
    pub stream: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RemoteTasks {
    #[serde(default)]
    pub tasks: Vec<RemoteTask>,
}

/// One waiting change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatchEntry {
    pub client_id: String,
    pub change: TaskChange,
    pub attempts: u32,
    pub next_attempt_at: u64,
    pub state: EntryState,
    pub last_error: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct PatchFile {
    version: u32,
    entries: Vec<PatchEntry>,
}

/// `patches.json`: at most one entry per task, oldest first.
pub struct PatchQueue {
    path: PathBuf,
    file: PatchFile,
}

impl PatchQueue {
    pub fn open(dir: &Path) -> Result<Self, Error> {
        create_private_dir(dir)?;
        let path = dir.join(PATCHES_FILE);
        let file = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<PatchFile>(&bytes).unwrap_or_else(|e| {
                // Keep the bytes beside it, as the capture queue does; the local tasks still hold every value.
                let aside = dir.join(format!("{PATCHES_FILE}.corrupt-{}", crate::now_secs()));
                if let Err(err) = write_private(&aside, &bytes) {
                    log::error!("could not keep the unreadable change queue aside: {err}");
                }
                log::error!("change queue unreadable ({e}); kept as {}", aside.display());
                PatchFile { version: 1, ..Default::default() }
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => PatchFile { version: 1, ..Default::default() },
            Err(e) => return Err(e.into()),
        };
        Ok(Self { path, file })
    }

    pub fn entries(&self) -> &[PatchEntry] {
        &self.file.entries
    }

    /// Queue a change, merged into a waiting one for the same task, or replacing a refused one (which becomes
    /// pending again). Returns only after it is on disk.
    pub fn push(&mut self, client_id: &str, change: TaskChange, now: u64) -> Result<(), Error> {
        let before = self.file.entries.clone();
        match self.file.entries.iter_mut().find(|e| e.client_id == client_id) {
            Some(e) => {
                // Into a waiting change: merged, newest value wins. Into a refused one: replaced, so the value the
                // server refused is not sent again with every later edit (the panel resends the task's full state
                // once when it sees a refusal, see panel.js refreshSyncState).
                if e.state == EntryState::Rejected {
                    e.change = change;
                } else {
                    e.change.merge(change);
                }
                e.state = EntryState::Pending;
                e.attempts = 0;
                e.next_attempt_at = now;
                e.last_error = None;
            }
            None => self.file.entries.push(PatchEntry {
                client_id: client_id.to_string(),
                change,
                attempts: 0,
                next_attempt_at: now,
                state: EntryState::Pending,
                last_error: None,
            }),
        }
        if let Err(e) = self.persist() {
            self.file.entries = before;
            return Err(e);
        }
        Ok(())
    }

    pub fn due(&self, now: u64) -> Vec<PatchEntry> {
        self.file.entries.iter().filter(|e| e.state == EntryState::Pending && e.next_attempt_at <= now).cloned().collect()
    }

    pub fn next_due_at(&self) -> Option<u64> {
        self.file.entries.iter().filter(|e| e.state == EntryState::Pending).map(|e| e.next_attempt_at).min()
    }

    /// The server has it (or has no such task). Removed only if nothing newer was merged in meanwhile.
    pub fn mark_done(&mut self, sent: &PatchEntry) -> Result<(), Error> {
        self.file.entries.retain(|e| !(e.client_id == sent.client_id && e.change == sent.change));
        self.persist()
    }

    pub fn mark_retry(&mut self, client_id: &str, now: u64, error: &str) -> Result<(), Error> {
        if let Some(e) = self.file.entries.iter_mut().find(|e| e.client_id == client_id) {
            e.attempts = e.attempts.saturating_add(1);
            e.next_attempt_at = now.saturating_add(backoff_secs(e.attempts));
            e.last_error = Some(error.to_string());
        }
        self.persist()
    }

    /// Refused for good, unless a newer change was merged in while it was on the wire (then that one is sent).
    pub fn mark_rejected(&mut self, sent: &PatchEntry, error: &str) -> Result<(), Error> {
        if let Some(e) = self.file.entries.iter_mut().find(|e| e.client_id == sent.client_id && e.change == sent.change) {
            e.state = EntryState::Rejected;
            e.last_error = Some(error.to_string());
        }
        self.persist()
    }

    /// Explicit user action only.
    pub fn discard(&mut self, client_id: &str) -> Result<(), Error> {
        self.file.entries.retain(|e| e.client_id != client_id);
        self.persist()
    }

    fn persist(&self) -> Result<(), Error> {
        let bytes = serde_json::to_vec_pretty(&self.file).map_err(|e| Error::Storage(e.to_string()))?;
        write_private_atomic(&self.path, &bytes)
    }
}

/// Check a task id before it is queued or put in a URL path.
pub fn checked_client_id(id: &str) -> Result<&str, Error> {
    if is_uuid(id) {
        Ok(id)
    } else {
        Err(Error::BadClientId)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11";

    #[test]
    fn iso_instants() {
        assert_eq!(iso_from_ms(0).unwrap(), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_ms(1_764_610_200_000).unwrap(), "2025-12-01T17:30:00Z");
        assert_eq!(iso_from_ms(951_782_400_999).unwrap(), "2000-02-29T00:00:00Z", "leap day, ms dropped");
        assert_eq!(iso_from_ms(1_935_833_400_000).unwrap(), "2031-05-06T11:30:00Z");
        assert_eq!(iso_from_ms(253_402_300_799_000).unwrap(), "9999-12-31T23:59:59Z");
        assert!(iso_from_ms(253_402_300_800_000).is_none(), "year 10000");
        assert!(iso_from_ms(-1).is_none());
    }

    #[test]
    fn null_absent_and_value_are_three_different_things() {
        let c: TaskChange = serde_json::from_value(json!({"link": null, "deadline_at_ms": 1_764_610_200_000_i64})).unwrap();
        assert_eq!(c.link, Some(None), "null clears");
        assert_eq!(c.timer_started_at_ms, None, "absent leaves it alone");
        let wire = Value::Object(c.to_wire());
        assert_eq!(wire, json!({"link": null, "deadline_at": "2025-12-01T17:30:00Z"}));
    }

    #[test]
    fn timer_fields_are_seconds_and_instants() {
        let c = TaskChange { tracked_ms: Some(90_999), timer_started_at_ms: Some(Some(1_764_610_200_000)), ..Default::default() };
        assert_eq!(Value::Object(c.to_wire()), json!({"tracked_seconds": 90, "timer_started_at": "2025-12-01T17:30:00Z"}));
        let stop = TaskChange { tracked_ms: Some(1_800_000), timer_started_at_ms: Some(None), done: Some(true), ..Default::default() };
        assert_eq!(Value::Object(stop.to_wire()), json!({"tracked_seconds": 1800, "timer_started_at": null, "done": true}));
    }

    #[test]
    fn validation() {
        let bad_text = TaskChange { text: Some("  ".into()), ..Default::default() };
        assert!(matches!(bad_text.validated(), Err(Error::EmptyText)));
        let long = TaskChange { text: Some("x".repeat(301)), ..Default::default() };
        assert!(matches!(long.validated(), Err(Error::TextTooLong)));
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "https://user:pw@example.com"] {
            let c = TaskChange { link: Some(Some(bad.into())), ..Default::default() };
            assert!(matches!(c.validated(), Err(Error::BadLink)), "{bad}");
        }
        let blank = TaskChange { link: Some(Some("  ".into())), ..Default::default() }.validated().unwrap();
        assert_eq!(blank.link, Some(None), "an emptied link clears it");
        let spaced = TaskChange { link: Some(Some("https://example.com/a b\t".into())), ..Default::default() }.validated().unwrap();
        assert_eq!(spaced.link, Some(Some("https://example.com/a%20b".into())), "sent encoded, never raw");
        let neg = TaskChange { deadline_at_ms: Some(Some(-5)), ..Default::default() };
        assert!(matches!(neg.validated(), Err(Error::BadTime)));
        let huge = TaskChange { tracked_ms: Some((MAX_TRACKED_SECONDS + 1) * 1000), ..Default::default() };
        assert!(matches!(huge.validated(), Err(Error::BadTime)));
        assert!(checked_client_id("../../vault/items").is_err());
        assert!(checked_client_id(ID).is_ok());
    }

    /// Window titles, app names, bundle ids, allowed windows and focus logs never leave the Mac: a change has no
    /// field for them, so even if the web layer passed them along, they are dropped before the wire.
    #[test]
    fn window_and_focus_data_never_reach_the_wire() {
        let from_panel = json!({
            "text": "Call the bank", "done": false, "link": "https://example.com/a", "tracked_ms": 5000,
            "timer_started_at_ms": null, "window": "Quarterly report", "title": "Quarterly report", "app": "Safari",
            "bundle_id": "com.apple.Safari", "bundleId": "com.apple.Safari",
            "primary": {"app": "Safari", "title": "Quarterly report"}, "allowed": [{"app": "Notes", "title": "Outline"}],
            "session": {"away_ms": 4, "app": "Safari"}, "away_ms": 4, "domino": "2026-12-11", "stream": "kahf"
        });
        let change: TaskChange = serde_json::from_value(from_panel).unwrap();
        let wire = serde_json::to_string(&change.validated().unwrap().to_wire()).unwrap();
        for key in ["window", "title", "Safari", "bundle", "Notes", "Outline", "primary", "allowed", "session", "away", "domino", "stream", "Quarterly"] {
            assert!(!wire.contains(key), "{key} leaked into {wire}");
        }
        assert_eq!(serde_json::from_str::<Value>(&wire).unwrap(),
                   json!({"text": "Call the bank", "done": false, "link": "https://example.com/a", "tracked_seconds": 5, "timer_started_at": null}));
    }

    #[test]
    fn changes_for_one_task_merge_newest_wins() {
        let dir = tempfile::tempdir().unwrap();
        let mut q = PatchQueue::open(dir.path()).unwrap();
        q.push(ID, TaskChange { text: Some("a".into()), tracked_ms: Some(1000), timer_started_at_ms: Some(Some(5)), ..Default::default() }, 1).unwrap();
        q.push(ID, TaskChange { tracked_ms: Some(9000), timer_started_at_ms: Some(None), ..Default::default() }, 2).unwrap();
        assert_eq!(q.entries().len(), 1);
        let c = &q.entries()[0].change;
        assert_eq!((c.text.as_deref(), c.tracked_ms, c.timer_started_at_ms), (Some("a"), Some(9000), Some(None)));
        // Survives a restart.
        let q = PatchQueue::open(dir.path()).unwrap();
        assert_eq!(q.entries()[0].change.tracked_ms, Some(9000));
    }

    #[test]
    fn a_change_merged_while_sending_is_not_lost() {
        let dir = tempfile::tempdir().unwrap();
        let mut q = PatchQueue::open(dir.path()).unwrap();
        q.push(ID, TaskChange { done: Some(true), ..Default::default() }, 1).unwrap();
        let sent = q.due(1).remove(0);
        q.push(ID, TaskChange { text: Some("renamed".into()), ..Default::default() }, 2).unwrap();
        q.mark_done(&sent).unwrap();
        assert_eq!(q.entries().len(), 1, "the newer change is still waiting");
        q.mark_rejected(&sent, "x").unwrap();
        assert_eq!(q.entries()[0].state, EntryState::Pending, "a refusal of the older body does not park the newer one");
        let newest = q.due(2).remove(0);
        q.mark_rejected(&newest, "HTTP 422").unwrap();
        assert_eq!(q.entries()[0].state, EntryState::Rejected);
        assert!(q.due(u64::MAX).is_empty(), "refused changes are not retried automatically");
        q.push(ID, TaskChange { text: Some("fixed".into()), ..Default::default() }, 3).unwrap();
        assert_eq!(q.entries()[0].state, EntryState::Pending, "a newer change replaces a refused one");
        assert_eq!(q.entries()[0].change, TaskChange { text: Some("fixed".into()), ..Default::default() },
                   "replaced, not merged: the refused values are not sent again");
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let mut q = PatchQueue::open(dir.path()).unwrap();
        q.push(ID, TaskChange { done: Some(true), ..Default::default() }, 1).unwrap();
        assert_eq!(fs::metadata(dir.path().join(PATCHES_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn remote_tasks_tolerate_extra_and_missing_fields() {
        let r: RemoteTasks = serde_json::from_value(json!({"tasks": [
            {"client_id": ID, "id": 4, "text": "x", "status": "open", "done": false, "link": null, "deadline_at": null,
             "tracked_seconds": 90, "timer_started_at": "2026-12-01T09:00:00Z", "due_on": null, "scheduled_on": "2026-12-01",
             "lane": null, "stream": "kahf", "products": [], "future": {"a": 1}},
            {"client_id": ID}]})).unwrap();
        assert_eq!(r.tasks[0].tracked_seconds, 90);
        assert_eq!(r.tasks[0].timer_started_at.as_deref(), Some("2026-12-01T09:00:00Z"));
        assert_eq!(r.tasks[1].text, "");
    }
}
