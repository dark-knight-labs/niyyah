//! Two-way task sync against a scripted server: PATCH queued offline, ordered after the capture, errors kept or
//! surfaced; the task list read back with the ids that still have local changes.

mod common;

use common::*;
use niyyah_capture_core::{Capture, TaskChange};
use serde_json::json;

const ID: &str = "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11";
const DEAD: &str = "http://127.0.0.1:1";

fn stop_timer(tracked_ms: u64) -> TaskChange {
    TaskChange { tracked_ms: Some(tracked_ms), timer_started_at_ms: Some(None), ..Default::default() }
}

fn patches(mock: &Mock) -> Vec<Seen> {
    mock.seen().into_iter().filter(|s| s.method == "PATCH").collect()
}

#[test]
fn a_change_is_patched_by_client_id_with_server_units() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![]);
    let c = capturer(dir.path(), &mock.url);
    let change = TaskChange {
        text: Some("Renamed".into()),
        done: Some(true),
        link: Some(None),
        tracked_ms: Some(1_800_400),
        timer_started_at_ms: Some(None),
        ..Default::default()
    };
    c.queue_change(ID, change, 0).unwrap();
    let r = c.flush(0);
    assert_eq!(r.patched, 1, "{r:?}");
    let seen = patches(&mock);
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].path, format!("/api/v1/capture/tasks/{ID}"));
    assert_eq!(seen[0].auth.as_deref(), Some(format!("Bearer {TOKEN}").as_str()));
    let body: serde_json::Value = serde_json::from_str(&seen[0].body).unwrap();
    assert_eq!(body, json!({"text": "Renamed", "done": true, "link": null, "tracked_seconds": 1800, "timer_started_at": null}));
    assert_eq!(c.sync_state().waiting, 0);
}

#[test]
fn offline_changes_wait_merge_and_go_out_once_with_the_newest_values() {
    let dir = tempfile::tempdir().unwrap();
    let c = capturer(dir.path(), DEAD);
    c.queue_change(ID, TaskChange { tracked_ms: Some(1000), timer_started_at_ms: Some(Some(1_764_610_200_000)), ..Default::default() }, 0).unwrap();
    assert_eq!(c.flush(0).retrying, 1);
    c.queue_change(ID, stop_timer(61_000), 1).unwrap();
    assert_eq!(c.sync_state().waiting, 1, "one entry per task");
    assert!(c.sync_state().last_error.is_none(), "a newer change starts a fresh retry");
    let mock = Mock::start(vec![]);
    c.save_settings(&mock.url, TOKEN).unwrap();
    assert_eq!(c.flush(10).patched, 1);
    let seen = patches(&mock);
    assert_eq!(seen.len(), 1);
    let body: serde_json::Value = serde_json::from_str(&seen[0].body).unwrap();
    assert_eq!(body, json!({"tracked_seconds": 61, "timer_started_at": null}), "the newest timer state wins");
}

#[test]
fn a_change_waits_for_its_capture_and_follows_it() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(503, "{}")]);
    let c = capturer(dir.path(), &mock.url);
    c.submit(Capture { text: "Call the bank".into(), stream: "OT".into(), client_id: Some(ID.into()), ..Default::default() }, 0).unwrap();
    c.queue_change(ID, TaskChange { done: Some(true), ..Default::default() }, 0).unwrap();
    let r = c.flush(0);
    assert_eq!((r.sent, r.patched), (0, 0), "the capture failed, so its change must not go first: {r:?}");
    assert!(patches(&mock).is_empty());
    let r = c.flush(5);
    assert_eq!((r.sent, r.patched), (1, 1), "{r:?}");
    let order: Vec<String> = mock.seen().iter().map(|s| s.method.clone()).collect();
    assert_eq!(order, ["POST", "POST", "PATCH"]);
}

#[test]
fn transient_errors_back_off_and_keep_the_change() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(500, "{}"), Resp::Json(429, "{}")]);
    let c = capturer(dir.path(), &mock.url);
    c.queue_change(ID, stop_timer(5000), 0).unwrap();
    assert_eq!(c.flush(0).retrying, 1);
    assert_eq!(c.next_due_at(), Some(5));
    assert_eq!(c.flush(5).retrying, 1);
    assert_eq!(c.next_due_at(), Some(15));
    assert_eq!(c.flush(15).patched, 1);
    assert_eq!(c.next_due_at(), None);
}

#[test]
fn a_refused_token_keeps_the_change_and_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(403, r#"{"detail":"These routes are for device tokens"}"#)]);
    let c = capturer(dir.path(), &mock.url);
    c.queue_change(ID, stop_timer(5000), 0).unwrap();
    let r = c.flush(0);
    assert!(r.auth_failed);
    let state = c.sync_state();
    assert_eq!(state.waiting, 1);
    assert!(state.last_error.unwrap().contains("403"));
}

#[test]
fn a_422_is_parked_as_refused_until_a_newer_change_replaces_it() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(422, r#"{"detail":"timer_started_at is in the future"}"#)]);
    let c = capturer(dir.path(), &mock.url);
    c.queue_change(ID, stop_timer(5000), 0).unwrap();
    assert_eq!(c.flush(0).rejected, 1);
    let state = c.sync_state();
    assert_eq!((state.waiting, state.refused.len()), (0, 1));
    assert_eq!(state.refused[0].client_id, ID);
    assert!(state.refused[0].error.contains("422"));
    assert_eq!(c.flush(1000).patched, 0, "never retried by itself");
    c.queue_change(ID, stop_timer(6000), 2000).unwrap();
    assert_eq!(c.flush(2000).patched, 1);
    assert!(c.sync_state().refused.is_empty());
    c.queue_change(ID, stop_timer(7000), 3000).unwrap();
    c.discard_change(ID).unwrap();
    assert_eq!(c.sync_state().waiting, 0, "dismiss forgets it");
}

#[test]
fn a_task_the_server_does_not_have_is_dropped_not_retried() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(404, r#"{"detail":"No task for this client_id on this device"}"#)]);
    let c = capturer(dir.path(), &mock.url);
    c.queue_change(ID, stop_timer(5000), 0).unwrap();
    let r = c.flush(0);
    assert_eq!((r.missing, r.retrying), (1, 0), "{r:?}");
    assert_eq!(c.sync_state(), Default::default());
}

#[test]
fn bad_ids_and_values_are_refused_before_the_queue() {
    let dir = tempfile::tempdir().unwrap();
    let c = capturer(dir.path(), DEAD);
    assert!(c.queue_change("../vault/items", stop_timer(1), 0).is_err(), "never a path outside the task route");
    assert!(c.queue_change(ID, TaskChange { link: Some(Some("javascript:alert(1)".into())), ..Default::default() }, 0).is_err());
    c.queue_change(ID, TaskChange::default(), 0).unwrap();
    assert_eq!(c.sync_state().waiting, 0, "an empty change is a no-op");
}

#[test]
fn pull_reads_the_device_tasks_and_names_the_ids_with_changes_on_their_way() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![]);
    let c = capturer(dir.path(), &mock.url);
    let other = "11111111-2222-4333-8444-555555555555";
    c.submit(Capture { text: "queued".into(), stream: "OT".into(), client_id: Some(other.into()), ..Default::default() }, 0).unwrap();
    c.queue_change(ID, stop_timer(1), 0).unwrap();
    let reply = c.pull_tasks().unwrap();
    let get = mock.seen().into_iter().find(|s| s.method == "GET").unwrap();
    assert_eq!(get.path, "/api/v1/capture/tasks?include_done=true&limit=500");
    assert_eq!(reply.tasks.len(), 1);
    let t = &reply.tasks[0];
    assert_eq!((t.client_id.as_str(), t.text.as_str(), t.done, t.tracked_seconds), (ID, "Edited on the web", true, 90));
    assert_eq!(t.deadline_at.as_deref(), Some("2026-12-01T11:30:00Z"));
    assert_eq!(reply.pending, vec![other.to_string(), ID.to_string()]);
}

#[test]
fn pull_errors_are_clear() {
    let dir = tempfile::tempdir().unwrap();
    for (resp, expect) in [
        (Resp::Json(404, r#"{"detail":"Not Found"}"#), "no task sync"),
        (Resp::Json(401, r#"{"detail":"bad"}"#), "401"),
        (Resp::Json(200, r#"{"tasks": "nope"}"#), "not understood"),
        (Resp::Json(503, "{}"), "503"),
    ] {
        let mock = Mock::start(vec![resp]);
        let c = capturer(dir.path(), &mock.url);
        let e = c.pull_tasks().unwrap_err().to_string();
        assert!(e.contains(expect), "{e}");
        assert!(!e.contains(TOKEN.strip_prefix("nyd_").unwrap()));
        drop(c);
        let _ = std::fs::remove_file(dir.path().join("settings.json"));
    }
    assert!(capturer(dir.path(), DEAD).pull_tasks().is_err(), "offline is an error the panel shows, never a crash");
}

#[test]
fn a_capture_carries_its_task_extras() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![]);
    let c = capturer(dir.path(), &mock.url);
    c.submit(
        Capture {
            text: "Call the bank".into(),
            stream: "OT".into(),
            client_id: Some(ID.into()),
            link: Some("https://example.com/a".into()),
            deadline_at_ms: Some(1_764_610_200_000),
            tracked_ms: Some(0),
            timer_started_at_ms: Some(1_764_610_200_000),
            ..Default::default()
        },
        0,
    )
    .unwrap();
    assert_eq!(c.flush(0).sent, 1);
    let body: serde_json::Value = serde_json::from_str(&mock.seen()[0].body).unwrap();
    assert_eq!(body, json!({"text": "Call the bank", "stream": "OT", "client_id": ID, "link": "https://example.com/a",
                            "deadline_at": "2025-12-01T17:30:00Z", "timer_started_at": "2025-12-01T17:30:00Z"}));
}

#[test]
fn a_change_blocked_behind_a_refused_capture_does_not_keep_the_sender_awake() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![Resp::Json(422, r#"{"detail":"unknown stream"}"#)]);
    let c = capturer(dir.path(), &mock.url);
    c.submit(Capture { text: "x".into(), stream: "OT".into(), client_id: Some(ID.into()), ..Default::default() }, 0).unwrap();
    c.queue_change(ID, stop_timer(1000), 0).unwrap();
    assert_eq!(c.flush(0).rejected, 1);
    assert_eq!(c.next_due_at(), None, "nothing can be sent until the capture is retried or dismissed");
    assert!(patches(&mock).is_empty(), "never a PATCH before its POST");
}

#[test]
fn pull_reports_a_change_that_was_queued_when_it_started_even_if_sent_since() {
    // pending = ids queued before the request UNION ids queued after it. Here the change is queued before the
    // pull and still queued after (DEAD flush); the union keeps it. After it is sent, it is no longer pending.
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(vec![]);
    let c = capturer(dir.path(), &mock.url);
    c.queue_change(ID, stop_timer(3_600_000), 0).unwrap();
    assert!(c.pull_tasks().unwrap().pending.contains(&ID.to_string()));
    assert_eq!(c.flush(0).patched, 1);
    assert!(!c.pull_tasks().unwrap().pending.contains(&ID.to_string()));
}
