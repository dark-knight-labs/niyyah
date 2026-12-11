//! HTTP client for the four routes a device token may use (`docs/capture-api.md`).
//!
//! - `POST  /api/v1/vault/items`
//! - `GET   /api/v1/capture/options`
//! - `GET   /api/v1/capture/tasks`
//! - `PATCH /api/v1/capture/tasks/{client_id}`
//!
//! The token goes only in the `Authorization` header to the configured host.
//! Redirects are never followed, so a redirect cannot carry it to another host.

use std::io::Read;
use std::time::Duration;

use url::Url;

use crate::error::Error;
use crate::options::Options;
use crate::payload::ItemPayload;
use crate::sync::{checked_client_id, RemoteTask, RemoteTasks};
use crate::token::Token;
use crate::url_guard::{endpoint, parse_base_url};

pub const ITEMS_PATH: &str = "/api/v1/vault/items";
/// Upper bound for the options reply body.
const MAX_OPTIONS_BYTES: u64 = 1 << 20;
pub const OPTIONS_PATH: &str = "/api/v1/capture/options";
pub const TASKS_PATH: &str = "/api/v1/capture/tasks";
/// Upper bound for the task list reply (500 tasks of at most a few KB each).
const MAX_TASKS_BYTES: u64 = 4 << 20;

/// How one POST ended, in the terms the queue acts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SendOutcome {
    /// 2xx: the server has it.
    Created,
    /// Network error, timeout, 408/425/429/5xx, or an unexpected redirect: try again later.
    Retry(String),
    /// 401/403: the token is wrong, revoked or not allowed. Keep the capture, tell the user.
    AuthFailed(u16),
    /// Another 4xx: the server will never accept this capture as is.
    Rejected(String),
    /// PATCH only, 404: the server has no task for this id on this device (never filed, or deleted in Niyyah).
    Missing,
}

pub struct Client {
    base: Url,
    agent: ureq::Agent,
}

impl Client {
    /// `base_url` must be https (http only to localhost).
    pub fn new(base_url: &str) -> Result<Self, Error> {
        let base = parse_base_url(base_url)?;
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout_connect(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .user_agent(concat!("niyyah-capture/", env!("CARGO_PKG_VERSION")))
            .build();
        Ok(Self { base, agent })
    }

    /// POST one capture. A 422 is a real error (unknown stream, text too long): it is refused and shown,
    /// never retried.
    pub fn post_item(&self, token: &Token, item: &ItemPayload) -> SendOutcome {
        let res = self
            .agent
            .post(&endpoint(&self.base, ITEMS_PATH))
            .set("Authorization", &format!("Bearer {}", token.expose()))
            .set("Accept", "application/json")
            .send_json(item);
        classify(res)
    }

    /// PATCH the fields of one task this device filed. 404 is [`SendOutcome::Missing`], not a retry: the route
    /// exists on every server that has the sync routes, and a server without them cannot store the change anyway.
    pub fn patch_task(&self, token: &Token, client_id: &str, body: &serde_json::Map<String, serde_json::Value>) -> SendOutcome {
        let Ok(id) = checked_client_id(client_id) else {
            return SendOutcome::Rejected("that task has no Niyyah id".into());
        };
        let res = self
            .agent
            .request("PATCH", &endpoint(&self.base, &format!("{TASKS_PATH}/{id}")))
            .set("Authorization", &format!("Bearer {}", token.expose()))
            .set("Accept", "application/json")
            .send_json(body);
        match res {
            Err(ureq::Error::Status(404, _)) => SendOutcome::Missing,
            other => classify(other),
        }
    }

    /// The tasks this device filed, open and done, newest first.
    pub fn list_tasks(&self, token: &Token) -> Result<Vec<RemoteTask>, Error> {
        let url = endpoint(&self.base, &format!("{TASKS_PATH}?include_done=true&limit=500"));
        let res = self
            .agent
            .get(&url)
            .set("Authorization", &format!("Bearer {}", token.expose()))
            .set("Accept", "application/json")
            .call();
        match res {
            Ok(resp) if (200..300).contains(&resp.status()) => serde_json::from_reader::<_, RemoteTasks>(resp.into_reader().take(MAX_TASKS_BYTES))
                .map(|r| r.tasks)
                .map_err(|_| Error::Sync("the task list reply was not understood".into())),
            Ok(resp) => Err(Error::Sync(format!("HTTP {}", resp.status()))),
            Err(ureq::Error::Status(code @ (401 | 403), _)) => Err(Error::Sync(format!("the token was refused (HTTP {code}); check Settings"))),
            Err(ureq::Error::Status(404, _)) => Err(Error::SyncUnsupported),
            Err(ureq::Error::Status(code, _)) => Err(Error::Sync(format!("HTTP {code}"))),
            Err(ureq::Error::Transport(t)) => Err(Error::Sync(transport_kind(&t))),
        }
    }

    pub fn get_options(&self, token: &Token) -> Result<Options, Error> {
        let url = endpoint(&self.base, OPTIONS_PATH);
        let res = self
            .agent
            .get(&url)
            .set("Authorization", &format!("Bearer {}", token.expose()))
            .set("Accept", "application/json")
            .call();
        match res {
            Ok(resp) if (200..300).contains(&resp.status()) => {
                // A well-behaved reply is a few KB; never read more than 1 MiB from a server.
                serde_json::from_reader::<_, Options>(resp.into_reader().take(MAX_OPTIONS_BYTES)).map_err(|_| Error::Fetch("the options reply was not understood".into()))
            }
            Ok(resp) => Err(Error::Fetch(format!("HTTP {}", resp.status()))),
            Err(ureq::Error::Status(code, _)) => Err(Error::Fetch(format!("HTTP {code}"))),
            Err(ureq::Error::Transport(t)) => Err(Error::Fetch(transport_kind(&t))),
        }
    }
}

fn classify(res: Result<ureq::Response, ureq::Error>) -> SendOutcome {
    match res {
        Ok(resp) => {
            let s = resp.status();
            if (200..300).contains(&s) {
                SendOutcome::Created
            } else {
                // 3xx (redirects are off): the server URL is probably wrong. Keep the capture.
                SendOutcome::Retry(format!("unexpected HTTP {s}; check the server URL"))
            }
        }
        Err(ureq::Error::Status(code, _)) => match code {
            401 | 403 => SendOutcome::AuthFailed(code),
            408 | 425 | 429 | 500..=599 => SendOutcome::Retry(format!("HTTP {code}")),
            // The route is not there: almost always a wrong server URL, which the user can fix. Keep the capture.
            404 | 405 => SendOutcome::Retry(format!("HTTP {code}; check the server URL")),
            _ => SendOutcome::Rejected(format!("the server refused this capture (HTTP {code})")),
        },
        Err(ureq::Error::Transport(t)) => SendOutcome::Retry(transport_kind(&t)),
    }
}

/// A short label for a transport failure. Deliberately not the full error text.
fn transport_kind(t: &ureq::Transport) -> String {
    format!("network: {:?}", t.kind())
}
