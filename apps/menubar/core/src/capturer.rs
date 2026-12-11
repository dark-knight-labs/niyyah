//! The one object the app shell talks to: settings, token, options cache, capture queue, change queue, flush,
//! and the task list read back from Niyyah.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};

use crate::client::{Client, SendOutcome};
use crate::error::Error;
use crate::options::Options;
use crate::payload::Capture;
use crate::queue::{create_private_dir, write_private_atomic, Entry, EntryState, Queue};
use crate::sync::{checked_client_id, PatchQueue, RemoteTask, TaskChange};
use crate::token::{Token, TokenStore};
use crate::url_guard::parse_base_url;

pub const SETTINGS_FILE: &str = "settings.json";
pub const OPTIONS_FILE: &str = "options.json";

#[derive(Debug, Default, Serialize, Deserialize)]
struct Settings {
    server_url: Option<String>,
}

/// What one `flush` did.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct FlushReport {
    pub sent: usize,
    /// Still queued after a transient failure (network, 5xx, 429).
    pub retrying: usize,
    /// Parked because the server refused them for good.
    pub rejected: usize,
    /// The token was refused (401/403): nothing more is sent until the user fixes it.
    pub auth_failed: bool,
    /// Another flush was already running.
    pub busy: bool,
    /// No server URL or no token yet: captures wait in the queue.
    pub not_configured: bool,
    /// Task changes the server confirmed.
    pub patched: usize,
    /// Task changes for a task the server does not have (never filed, or deleted in Niyyah): dropped, the local
    /// task keeps every value.
    pub missing: usize,
}

/// `GET /api/v1/capture/tasks`, plus which of those tasks still have local changes on their way, so the panel
/// never overwrites a value it has not sent yet.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct PullReply {
    pub tasks: Vec<RemoteTask>,
    /// Task ids with a capture or a change still queued here (waiting or refused).
    pub pending: Vec<String>,
}

/// What the panel shows about the change queue.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SyncState {
    /// Changes waiting to be sent (or retried).
    pub waiting: usize,
    /// Changes the server refused for good, with its reason. Replaced by a newer change for the same task.
    pub refused: Vec<RefusedChange>,
    /// The last error of a waiting change, if any (network, token).
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RefusedChange {
    pub client_id: String,
    pub error: String,
}

pub struct Capturer {
    dir: PathBuf,
    store: Box<dyn TokenStore>,
    settings: Mutex<Settings>,
    queue: Mutex<Queue>,
    patches: Mutex<PatchQueue>,
    /// Session cache of the options reply.
    options: Mutex<Option<Options>>,
    flush_lock: Mutex<()>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl Capturer {
    /// `dir` is the app data folder (created 0700). The token lives in `store`, never under `dir`.
    pub fn open(dir: &Path, store: Box<dyn TokenStore>) -> Result<Self, Error> {
        create_private_dir(dir)?;
        let settings = match fs::read(dir.join(SETTINGS_FILE)) {
            Ok(b) => serde_json::from_slice(&b).unwrap_or_default(),
            Err(_) => Settings::default(),
        };
        Ok(Self {
            dir: dir.to_path_buf(),
            store,
            settings: Mutex::new(settings),
            queue: Mutex::new(Queue::open(dir)?),
            patches: Mutex::new(PatchQueue::open(dir)?),
            options: Mutex::new(None),
            flush_lock: Mutex::new(()),
        })
    }

    // ---- settings -------------------------------------------------------------------------------------------

    pub fn server_url(&self) -> Option<String> {
        lock(&self.settings).server_url.clone()
    }

    /// Validate (https, or http to localhost) and save the server URL. Drops the options cache.
    /// Moving to a different origin (scheme, host, port) while a token is stored is refused: that token
    /// belongs to the old host and must never be sent to a new one. Use [`Capturer::save_settings`] with a
    /// new token, or clear the token first.
    pub fn set_server_url(&self, raw: &str) -> Result<String, Error> {
        let url = parse_base_url(raw)?;
        if self.origin_changes(&url) && self.has_token()? {
            return Err(Error::OriginChanged);
        }
        self.write_server_url(url.to_string().trim_end_matches('/'))
    }

    fn origin_changes(&self, new: &url::Url) -> bool {
        self.server_url().and_then(|old| parse_base_url(&old).ok()).is_some_and(|old| old.origin() != new.origin())
    }

    fn write_server_url(&self, url: &str) -> Result<String, Error> {
        let mut s = lock(&self.settings);
        s.server_url = Some(url.to_string());
        let bytes = serde_json::to_vec_pretty(&*s).map_err(|e| Error::Storage(e.to_string()))?;
        write_private_atomic(&self.dir.join(SETTINGS_FILE), &bytes)?;
        *lock(&self.options) = None;
        Ok(url.to_string())
    }

    /// The Settings form: server URL and, optionally, a pasted token. Order matters:
    /// 1. a pasted token is validated before anything is saved;
    /// 2. a different origin without a new token is refused (nothing changes; the old token stays with the old
    ///    host);
    /// 3. a different origin with a new token drops the old token first, then saves the URL, then stores the
    ///    new token, all while no send can run, so the old token never reaches the new host.
    pub fn save_settings(&self, raw_url: &str, raw_token: &str) -> Result<(), Error> {
        let token = if raw_token.trim().is_empty() { None } else { Some(Token::new(raw_token)?) };
        let url = parse_base_url(raw_url)?;
        let _no_send = lock(&self.flush_lock);
        let moving = self.origin_changes(&url);
        if moving && token.is_none() && self.has_token()? {
            return Err(Error::OriginChanged);
        }
        if moving {
            self.store.delete()?;
        }
        self.write_server_url(url.to_string().trim_end_matches('/'))?;
        if let Some(token) = token {
            self.store.set(&token)?;
            *lock(&self.options) = None;
        }
        Ok(())
    }

    // ---- token ----------------------------------------------------------------------------------------------

    /// Validate and hand the token to the store. The caller clears its paste field afterwards.
    pub fn set_token(&self, raw: &str) -> Result<(), Error> {
        let token = Token::new(raw)?;
        self.store.set(&token)?;
        *lock(&self.options) = None;
        Ok(())
    }

    pub fn has_token(&self) -> Result<bool, Error> {
        Ok(self.store.get()?.is_some())
    }

    pub fn clear_token(&self) -> Result<(), Error> {
        self.store.delete()
    }

    // ---- queue ----------------------------------------------------------------------------------------------

    /// Validate and persist a capture; returns its id once it is on disk. Does no network I/O, so the popover can close at once.
    pub fn submit(&self, capture: Capture, now: u64) -> Result<String, Error> {
        let capture = capture.validated()?;
        let id = lock(&self.queue).push(capture, now)?;
        log::info!("capture {id} queued");
        Ok(id)
    }

    pub fn pending(&self) -> Vec<Entry> {
        lock(&self.queue).entries().to_vec()
    }

    /// The earliest time a capture or a task change is due.
    pub fn next_due_at(&self) -> Option<u64> {
        let (captures, unfiled) = {
            let q = lock(&self.queue);
            (q.next_due_at(), q.entries().iter().filter_map(|e| e.capture.client_id.clone()).collect::<Vec<_>>())
        };
        // A change waiting behind its own capture is due when the capture is (or never, if the capture was refused):
        // counting it here would wake the sender every 5 s for nothing.
        let changes = lock(&self.patches)
            .entries()
            .iter()
            .filter(|e| e.state == EntryState::Pending && !unfiled.contains(&e.client_id))
            .map(|e| e.next_attempt_at)
            .min();
        captures.into_iter().chain(changes).min()
    }

    pub fn requeue(&self, id: &str, now: u64) -> Result<(), Error> {
        lock(&self.queue).requeue(id, now)
    }

    pub fn discard(&self, id: &str) -> Result<(), Error> {
        lock(&self.queue).discard(id)
    }

    /// Send every due capture, oldest first. Stops at the first transient or auth failure so a
    /// dead network costs one timeout, not one per capture. Safe to call from a timer thread.
    pub fn flush(&self, now: u64) -> FlushReport {
        let mut report = FlushReport::default();
        let Ok(_running) = self.flush_lock.try_lock() else {
            report.busy = true;
            return report;
        };
        let (Some(url), Ok(Some(token))) = (self.server_url(), self.store.get()) else {
            report.not_configured = true;
            return report;
        };
        let client = match Client::new(&url) {
            Ok(c) => c,
            Err(e) => {
                log::warn!("not sending: {e}");
                report.not_configured = true;
                return report;
            }
        };

        let due = lock(&self.queue).due(now);
        let mut stopped = false;
        for entry in due {
            let outcome = client.post_item(&token, &entry.capture.to_item());
            let mut q = lock(&self.queue);
            let saved = match &outcome {
                SendOutcome::Created => {
                    report.sent += 1;
                    log::info!("capture {} sent", entry.id);
                    q.mark_sent(&entry.id)
                }
                SendOutcome::Retry(why) => {
                    report.retrying += 1;
                    log::warn!("capture {} will be retried: {why}", entry.id);
                    q.mark_retry(&entry.id, now, why)
                }
                SendOutcome::AuthFailed(code) => {
                    report.auth_failed = true;
                    log::warn!("capture {} not accepted: token refused (HTTP {code})", entry.id);
                    q.mark_retry(&entry.id, now, &format!("the token was refused (HTTP {code}); check Settings"))
                }
                SendOutcome::Rejected(why) => {
                    report.rejected += 1;
                    log::warn!("capture {} rejected: {why}", entry.id);
                    q.mark_rejected(&entry.id, why)
                }
                // A POST never answers Missing (only a PATCH does); keep the capture if a server ever did.
                SendOutcome::Missing => q.mark_retry(&entry.id, now, "HTTP 404; check the server URL"),
            };
            if let Err(e) = saved {
                // The in-memory state is ahead of the disk; the next flush resends rather than loses.
                log::error!("could not save queue state: {e}");
            }
            if matches!(outcome, SendOutcome::Retry(_) | SendOutcome::AuthFailed(_) | SendOutcome::Missing) {
                stopped = true;
                break;
            }
        }
        if !stopped {
            self.flush_changes(&client, &token, now, &mut report);
        }
        report
    }

    /// Send due task changes, after the captures (a change to a task the server has not got yet would be a 404).
    /// A change waits while its task's capture is still queued here.
    fn flush_changes(&self, client: &Client, token: &Token, now: u64, report: &mut FlushReport) {
        // Changes first, captures second: the panel queues a task's capture before any change to it, so every
        // change in this snapshot has its capture either already sent or in the capture snapshot below.
        let due = lock(&self.patches).due(now);
        let unfiled: Vec<String> = lock(&self.queue).entries().iter().filter_map(|e| e.capture.client_id.clone()).collect();
        for entry in due.into_iter().filter(|e| !unfiled.contains(&e.client_id)) {
            let outcome = client.patch_task(token, &entry.client_id, &entry.change.to_wire());
            let mut q = lock(&self.patches);
            let saved = match &outcome {
                SendOutcome::Created => {
                    report.patched += 1;
                    q.mark_done(&entry)
                }
                SendOutcome::Missing => {
                    report.missing += 1;
                    log::info!("a task change was dropped: the server has no such task");
                    q.mark_done(&entry)
                }
                SendOutcome::Retry(why) => {
                    report.retrying += 1;
                    log::warn!("a task change will be retried: {why}");
                    q.mark_retry(&entry.client_id, now, why)
                }
                SendOutcome::AuthFailed(code) => {
                    report.auth_failed = true;
                    log::warn!("a task change was not accepted: token refused (HTTP {code})");
                    q.mark_retry(&entry.client_id, now, &format!("the token was refused (HTTP {code}); check Settings"))
                }
                SendOutcome::Rejected(why) => {
                    report.rejected += 1;
                    log::warn!("a task change was refused: {why}");
                    q.mark_rejected(&entry, &why.replace("capture", "change"))
                }
            };
            if let Err(e) = saved {
                log::error!("could not save the change queue: {e}");
            }
            if matches!(outcome, SendOutcome::Retry(_) | SendOutcome::AuthFailed(_)) {
                break;
            }
        }
    }

    // ---- task sync ------------------------------------------------------------------------------------------

    /// Queue a change to a task this app filed (by its client id). Validated first; returns once it is on disk.
    /// No network I/O. An empty change is a no-op.
    pub fn queue_change(&self, client_id: &str, change: TaskChange, now: u64) -> Result<(), Error> {
        let id = checked_client_id(client_id)?;
        let change = change.validated()?;
        if change.is_empty() {
            return Ok(());
        }
        lock(&self.patches).push(id, change, now)
    }

    pub fn sync_state(&self) -> SyncState {
        let q = lock(&self.patches);
        let waiting: Vec<_> = q.entries().iter().filter(|e| e.state == EntryState::Pending).collect();
        SyncState {
            waiting: waiting.len(),
            last_error: waiting.iter().find_map(|e| e.last_error.clone()),
            refused: q
                .entries()
                .iter()
                .filter(|e| e.state == EntryState::Rejected)
                .map(|e| RefusedChange { client_id: e.client_id.clone(), error: e.last_error.clone().unwrap_or_default() })
                .collect(),
        }
    }

    /// Explicit user action: forget a refused (or waiting) change. The local task keeps its values.
    pub fn discard_change(&self, client_id: &str) -> Result<(), Error> {
        lock(&self.patches).discard(client_id)
    }

    /// Read this device's tasks from Niyyah, with the ids that still have local changes on their way.
    pub fn pull_tasks(&self) -> Result<PullReply, Error> {
        // URL and token read together under the settings lock, so a host change in progress can never pair the new
        // token with the old host.
        let (url, token) = {
            let _settings = lock(&self.flush_lock);
            (self.server_url().ok_or(Error::NoServer)?, self.store.get()?.ok_or(Error::NoToken)?)
        };
        // Pending ids before AND after the request: a change sent (and so removed) while the list was on its way
        // may not be in the reply yet, and must not be overwritten by it.
        let mut pending = self.pending_ids();
        let tasks = Client::new(&url)?.list_tasks(&token)?;
        pending.extend(self.pending_ids());
        pending.sort();
        pending.dedup();
        Ok(PullReply { tasks, pending })
    }

    fn pending_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = lock(&self.queue).entries().iter().filter_map(|e| e.capture.client_id.clone()).collect();
        ids.extend(lock(&self.patches).entries().iter().map(|e| e.client_id.clone()));
        ids
    }

    // ---- options --------------------------------------------------------------------------------------------

    /// Block and product choices. The session cache answers unless `refresh`; on a failed fetch the last
    /// good copy on disk is used so a capture can still be filed offline.
    pub fn options(&self, refresh: bool) -> Result<Options, Error> {
        if !refresh {
            if let Some(o) = lock(&self.options).clone() {
                return Ok(o);
            }
        }
        match self.fetch_options() {
            Ok(o) => {
                if let Ok(bytes) = serde_json::to_vec_pretty(&o) {
                    if let Err(e) = write_private_atomic(&self.dir.join(OPTIONS_FILE), &bytes) {
                        log::warn!("could not save the options copy: {e}");
                    }
                }
                *lock(&self.options) = Some(o.clone());
                Ok(o)
            }
            Err(e) => match self.options_from_disk() {
                Some(o) => {
                    log::warn!("using saved options: {e}");
                    *lock(&self.options) = Some(o.clone());
                    Ok(o)
                }
                None => Err(e),
            },
        }
    }

    fn fetch_options(&self) -> Result<Options, Error> {
        let url = self.server_url().ok_or(Error::NoServer)?;
        let token = self.store.get()?.ok_or(Error::NoToken)?;
        Client::new(&url)?.get_options(&token)
    }

    fn options_from_disk(&self) -> Option<Options> {
        serde_json::from_slice(&fs::read(self.dir.join(OPTIONS_FILE)).ok()?).ok()
    }
}
