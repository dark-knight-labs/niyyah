use serde::{Deserialize, Serialize};

use crate::error::Error;
use crate::link::validate_web_link;
use crate::sync::{iso_from_ms, MAX_TRACKED_SECONDS};

pub const MAX_TEXT_CHARS: usize = 300;

/// What the user typed in the popover. Filed under a stream; no lane (the server's default applies).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Capture {
    pub text: String,
    /// The stream slug to file under. A capture always has one.
    pub stream: String,
    /// Product slugs, if any were picked (optional, any number). An older queue file has a single `product`.
    #[serde(default, alias = "product", deserialize_with = "one_or_many")]
    pub products: Vec<String>,
    /// The panel task's UUID: the retry key. Sent as `client_id` when it is a valid UUID.
    pub client_id: Option<String>,
    /// Optional task extras (`docs/capture-api.md`), in the panel's units. A queue file from an older build has
    /// none of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deadline_at_ms: Option<i64>,
    /// Banked time as of `timer_started_at_ms` (or as of the capture, when no timer runs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tracked_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timer_started_at_ms: Option<i64>,
    /// Already done when it is filed (ticked before its capture went out): sent as `status: "done"`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
}

/// A product is a slug string; an old queue entry may hold one string (or null) instead of a list.
fn one_or_many<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Wire {
        One(String),
        Many(Vec<String>),
    }
    Ok(match Option::<Wire>::deserialize(d)? {
        None => Vec::new(),
        Some(Wire::One(s)) => vec![s],
        Some(Wire::Many(v)) => v,
    })
}

/// Trim, drop blanks and repeats, keep the picker's order.
fn clean_products(products: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in products {
        let p = p.trim().to_string();
        if !p.is_empty() && !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

impl Capture {
    /// Trim and check before anything is queued.
    pub fn validated(mut self) -> Result<Self, Error> {
        self.text = self.text.trim().to_string();
        self.stream = self.stream.trim().to_string();
        self.products = clean_products(std::mem::take(&mut self.products));
        if self.text.is_empty() {
            return Err(Error::EmptyText);
        }
        if self.text.chars().count() > MAX_TEXT_CHARS {
            return Err(Error::TextTooLong);
        }
        if self.stream.is_empty() {
            return Err(Error::NoBlock);
        }
        self.link = self.link.map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
        if let Some(link) = self.link.take() {
            // Sent as parsed (spaces and the like percent-encoded): the server refuses raw spaces and control characters.
            let url = validate_web_link(&link)?;
            if url.as_str().len() > 2048 {
                return Err(Error::BadLink);
            }
            self.link = Some(url.to_string());
        }
        for ms in [self.deadline_at_ms, self.timer_started_at_ms].into_iter().flatten() {
            iso_from_ms(ms).ok_or(Error::BadTime)?;
        }
        if self.tracked_ms.is_some_and(|ms| ms / 1000 > MAX_TRACKED_SECONDS) {
            return Err(Error::BadTime);
        }
        Ok(self)
    }

    pub fn to_item(&self) -> ItemPayload {
        ItemPayload {
            // Sent so a retry after a lost reply is the same task, not a second one (the server dedupes on it).
            // Only a real UUID: anything else would be a 422 and park the capture.
            client_id: self.client_id.clone().filter(|id| is_uuid(id)),
            text: self.text.clone(),
            stream: self.stream.clone(),
            products: (!self.products.is_empty()).then(|| self.products.clone()),
            link: self.link.clone(),
            deadline_at: self.deadline_at_ms.and_then(iso_from_ms),
            // Zero is the server's default: not sent, so a plain capture stays a plain body.
            tracked_seconds: self.tracked_ms.map(|ms| (ms / 1000).min(MAX_TRACKED_SECONDS)).filter(|s| *s > 0),
            timer_started_at: self.timer_started_at_ms.and_then(iso_from_ms),
            status: self.done.then(|| "done".to_string()),
        }
    }
}

/// The JSON body of `POST /api/v1/vault/items`: text, stream, optional products and task extras (link, exact
/// deadline, tracked time, running timer). No `lane`, no `day`: the server files a device-token task on today,
/// under the stream. Nothing about windows, apps or focus sessions has a field here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ItemPayload {
    pub text: String,
    pub stream: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub products: Option<Vec<String>>,
    /// The retry key (a UUID), when the capture has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// ISO 8601 UTC.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deadline_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracked_seconds: Option<u64>,
    /// ISO 8601 UTC; absent = no timer running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timer_started_at: Option<String>,
    /// `"done"` for a task born done; absent = open (the server default).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

/// 8-4-4-4-12 hex, as the server's UUID field expects.
pub fn is_uuid(s: &str) -> bool {
    let groups: Vec<&str> = s.split('-').collect();
    groups.len() == 5
        && [8, 4, 4, 4, 12].iter().zip(&groups).all(|(n, g)| g.len() == *n && g.chars().all(|c| c.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cap(product: Option<&str>) -> Capture {
        Capture {
            text: "  Call the bank #errand ".into(),
            stream: "kahf".into(),
            products: product.map(String::from).into_iter().collect(),
            ..Default::default()
        }
    }

    #[test]
    fn payload_is_text_stream_and_optional_product_only() {
        let item = cap(Some("dns")).validated().unwrap().to_item();
        assert_eq!(serde_json::to_value(&item).unwrap(), json!({"text": "Call the bank #errand", "stream": "kahf", "products": ["dns"]}));
        let bare = serde_json::to_value(cap(None).validated().unwrap().to_item()).unwrap();
        assert_eq!(bare, json!({"text": "Call the bank #errand", "stream": "kahf"}), "a stream alone is a capture");
    }

    const ID: &str = "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11";

    #[test]
    fn a_valid_client_id_is_sent_as_the_retry_key() {
        let mut c = cap(Some("dns"));
        c.client_id = Some(ID.into());
        assert_eq!(
            serde_json::to_value(c.validated().unwrap().to_item()).unwrap(),
            json!({"text": "Call the bank #errand", "stream": "kahf", "products": ["dns"], "client_id": ID})
        );
    }

    #[test]
    fn a_client_id_that_is_not_a_uuid_is_not_sent() {
        for bad in ["7b1c-uuid", "", "3f2b8c1e6a0d4a5e9d571c2f0b7a9e11", "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e1", "zzzzzzzz-6a0d-4a5e-9d57-1c2f0b7a9e11"] {
            let mut c = cap(None);
            c.client_id = Some(bad.into());
            let v = serde_json::to_value(c.validated().unwrap().to_item()).unwrap();
            assert!(v.get("client_id").is_none(), "{bad:?} would be a 422: {v}");
        }
    }

    #[test]
    fn no_lane_no_day_no_block_ever() {
        for product in [None, Some("dns")] {
            let v = serde_json::to_value(cap(product).validated().unwrap().to_item()).unwrap();
            for key in ["lane", "day", "block"] {
                assert!(v.get(key).is_none(), "{key} must not be sent: {v}");
            }
        }
    }

    #[test]
    fn old_queue_entries_with_a_lane_still_load() {
        let c: Capture = serde_json::from_value(json!({"text": "x", "lane": "next", "stream": "OT"})).unwrap();
        assert!(serde_json::to_value(c.to_item()).unwrap().get("lane").is_none(), "the stored lane is dropped");
    }

    #[test]
    fn several_products_keep_their_order_and_lose_blanks_and_repeats() {
        let mut c = cap(None);
        c.products = vec!["dns".into(), " ".into(), "cart".into(), "dns".into(), " store ".into()];
        let v = serde_json::to_value(c.validated().unwrap().to_item()).unwrap();
        assert_eq!(v["products"], json!(["dns", "cart", "store"]));
    }

    #[test]
    fn an_old_queue_entry_with_one_product_string_still_loads() {
        let old: Capture = serde_json::from_value(json!({"text": "x", "stream": "OT", "product": "alisha"})).unwrap();
        assert_eq!(old.products, ["alisha"]);
        let none: Capture = serde_json::from_value(json!({"text": "x", "stream": "OT", "product": null})).unwrap();
        assert!(none.products.is_empty());
        let many: Capture = serde_json::from_value(json!({"text": "x", "stream": "OT", "products": ["a", "b"]})).unwrap();
        assert_eq!(many.products, ["a", "b"]);
    }

    #[test]
    fn validation_rules() {
        let mut c = cap(None);
        c.text = "   ".into();
        assert!(matches!(c.validated(), Err(Error::EmptyText)));
        let mut c = cap(None);
        c.text = "x".repeat(301);
        assert!(matches!(c.validated(), Err(Error::TextTooLong)));
        let mut c = cap(None);
        c.text = "é".repeat(300);
        assert!(c.validated().is_ok(), "300 characters, counted as characters not bytes");
        let mut c = cap(None);
        c.stream = " ".into();
        assert!(matches!(c.validated(), Err(Error::NoBlock)));
        assert!(cap(Some("  ")).validated().unwrap().products.is_empty());
    }

    #[test]
    fn task_extras_are_sent_in_server_units() {
        let mut c = cap(None);
        c.client_id = Some(ID.into());
        c.link = Some(" https://example.com/a ".into());
        c.deadline_at_ms = Some(1_764_610_200_000);
        c.tracked_ms = Some(90_999);
        c.timer_started_at_ms = Some(1_764_610_200_000);
        assert_eq!(
            serde_json::to_value(c.validated().unwrap().to_item()).unwrap(),
            json!({"text": "Call the bank #errand", "stream": "kahf", "client_id": ID, "link": "https://example.com/a",
                   "deadline_at": "2025-12-01T17:30:00Z", "tracked_seconds": 90, "timer_started_at": "2025-12-01T17:30:00Z"})
        );
        let mut zero = cap(None);
        zero.tracked_ms = Some(400);
        zero.link = Some("".into());
        assert_eq!(serde_json::to_value(zero.validated().unwrap().to_item()).unwrap(), json!({"text": "Call the bank #errand", "stream": "kahf"}),
                   "no time banked and an empty link: the plain body");
        let mut spaced = cap(None);
        spaced.link = Some("https://example.com/a b".into());
        assert_eq!(spaced.validated().unwrap().link.as_deref(), Some("https://example.com/a%20b"), "sent encoded, never raw");
        let mut bad = cap(None);
        bad.link = Some("javascript:alert(1)".into());
        assert!(matches!(bad.validated(), Err(Error::BadLink)));
        let mut done = cap(None);
        done.done = true;
        assert_eq!(serde_json::to_value(done.validated().unwrap().to_item()).unwrap()["status"], "done", "born done");
        let mut bad = cap(None);
        bad.deadline_at_ms = Some(-1);
        assert!(matches!(bad.validated(), Err(Error::BadTime)));
    }

    /// Window titles, app names, bundle ids, allowed windows and focus session logs never leave the Mac. The
    /// panel's own field names (`deadlineAt`, `trackedMs`, `startedAt`, `domino`) are not wire fields either:
    /// only the explicit extras are, mapped in `to_item`.
    #[test]
    fn local_only_fields_never_reach_the_wire() {
        let from_panel = json!({
            "text": "Call the bank", "stream": "kahf", "products": ["dns"], "client_id": "3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11",
            "lane": "now", "deadlineAt": 1, "window": "Quarterly report",
            "title": "Quarterly report", "app": "Safari", "bundle_id": "com.apple.Safari", "bundleId": "com.apple.Safari",
            "trackedMs": 5, "startedAt": 2, "done": false, "domino": "2026-12-11", "sync": {"name": "x"},
            "primary": {"app": "Safari", "title": "Quarterly report"}, "allowed": [{"app": "Notes", "title": "Outline"}],
            "session": {"app": "Safari", "away_ms": 3}, "away_ms": 3
        });
        let capture: Capture = serde_json::from_value(from_panel).unwrap();
        let wire = serde_json::to_string(&capture.validated().unwrap().to_item()).unwrap();
        for key in ["deadline", "tracked", "started", "done", "window", "title", "app", "bundle", "Safari", "lane", "now", "Notes",
                    "Outline", "primary", "allowed", "domino", "sync", "session", "away", "Quarterly"] {
            assert!(!wire.contains(key), "{key} leaked into {wire}");
        }
        assert!(wire.contains("Call the bank") && wire.contains("kahf") && wire.contains("dns"));
        assert!(wire.contains("3f2b8c1e-6a0d-4a5e-9d57-1c2f0b7a9e11"), "the retry key goes out");
    }
}
