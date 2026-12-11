//! `GET /api/v1/capture/options`: the user's streams to file under, each with its optional products.
//!
//! Contract (niyyah PR #118, `docs/capture-api.md`): every non-archived stream, products nested under each stream.
//! ```json
//! { "streams": [{"slug": "kahf", "name": "Kahf", "color": "violet", "products": []},
//!               {"slug": "alisha", "name": "Alisha Noor", "color": "rose", "products": [{"slug": "cart", "name": "Cart"}]}] }
//! ```
//! A stream has no short name: show `name`. The deprecated flat `products` and `day` are ignored. `blocks` (today's
//! schedule rows, `{block, start, end, what, stream}`) is read only for the panel's NOW / NEXT strip; captures are
//! never filed by block.

use serde::{Deserialize, Deserializer, Serialize};

/// `null` reads as the default: a server may send `"streams": null` or `"name": null`.
fn nullable<'de, D, T>(d: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Options {
    #[serde(default, deserialize_with = "nullable")]
    pub streams: Vec<StreamOption>,
    /// Today's schedule (weekday or weekend rows). Rows that are not objects are skipped.
    #[serde(default, deserialize_with = "lenient_blocks")]
    pub blocks: Vec<ScheduleBlock>,
}

/// One schedule row. `start` and `end` are "HH:MM" or a prayer name such as "fajr" (the panel skips those).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleBlock {
    #[serde(default, deserialize_with = "nullable")]
    pub block: String,
    #[serde(default, deserialize_with = "nullable")]
    pub start: String,
    #[serde(default, deserialize_with = "nullable")]
    pub end: String,
    #[serde(default, deserialize_with = "nullable")]
    pub what: String,
    #[serde(default, deserialize_with = "nullable")]
    pub stream: String,
}

/// At most this many schedule rows are kept (a real day has a dozen).
const MAX_BLOCKS: usize = 64;

fn lenient_blocks<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<ScheduleBlock>, D::Error> {
    let raw: Vec<serde_json::Value> = nullable(d)?;
    Ok(raw.into_iter().filter_map(|v| serde_json::from_value(v).ok()).take(MAX_BLOCKS).collect())
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StreamOption {
    #[serde(default, deserialize_with = "nullable")]
    pub slug: String,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
    /// A colour key ("violet", "rose", ...).
    #[serde(default, deserialize_with = "nullable")]
    pub color: String,
    #[serde(default, deserialize_with = "nullable")]
    pub products: Vec<ProductOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProductOption {
    #[serde(default, deserialize_with = "nullable")]
    pub slug: String,
    #[serde(default, deserialize_with = "nullable")]
    pub name: String,
}

/// What the picker shows for one stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PickerStream {
    /// The value filed as `stream`.
    pub value: String,
    /// The name on the chip.
    pub label: String,
    pub color: String,
    /// Optional second pick; empty when the stream has none.
    pub products: Vec<ProductOption>,
}

impl Options {
    /// Today's schedule rows for the NOW / NEXT strip: rows with a start and an end, texts trimmed and capped.
    pub fn schedule(&self) -> Vec<ScheduleBlock> {
        let cap = |s: &str| s.trim().chars().take(120).collect::<String>();
        self.blocks
            .iter()
            .filter(|b| !b.start.trim().is_empty() && !b.end.trim().is_empty())
            .map(|b| ScheduleBlock { block: cap(&b.block), start: cap(&b.start), end: cap(&b.end), what: cap(&b.what), stream: cap(&b.stream) })
            .collect()
    }

    /// Streams for the picker, in server order, one per slug.
    pub fn picker(&self) -> Vec<PickerStream> {
        let mut out: Vec<PickerStream> = Vec::new();
        for s in &self.streams {
            let value = s.slug.trim().to_string();
            if value.is_empty() || out.iter().any(|p| p.value == value) {
                continue;
            }
            let label = if s.name.trim().is_empty() { value.clone() } else { s.name.trim().to_string() };
            let products = s
                .products
                .iter()
                .filter(|p| !p.slug.trim().is_empty())
                .map(|p| ProductOption { slug: p.slug.clone(), name: if p.name.trim().is_empty() { p.slug.clone() } else { p.name.clone() } })
                .collect();
            out.push(PickerStream { value, label, color: s.color.clone(), products });
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_products_and_names() {
        let o: Options = serde_json::from_str(
            r#"{"streams":[
                 {"slug":"kahf","name":"Kahf","color":"violet","products":[]},
                 {"slug":"alisha","name":"Alisha Noor","color":"rose","products":[{"slug":"cart","name":"Cart"},{"slug":"store"}]},
                 {"slug":"solo","name":""}]}"#,
        )
        .unwrap();
        let p = o.picker();
        assert_eq!(p.iter().map(|s| s.label.as_str()).collect::<Vec<_>>(), ["Kahf", "Alisha Noor", "solo"], "the name is shown");
        assert!(p[0].products.is_empty(), "products are optional");
        assert_eq!(p[1].products.iter().map(|x| (x.slug.as_str(), x.name.as_str())).collect::<Vec<_>>(), [("cart", "Cart"), ("store", "store")]);
        assert_eq!(p[1].color, "rose");
    }

    #[test]
    fn deprecated_top_level_fields_are_ignored() {
        let o: Options = serde_json::from_str(
            r#"{"streams":[{"slug":"alisha","name":"Alisha Noor","products":[]}],
                "products":[{"slug":"old","name":"Old","block":"alisha"}],
                "blocks":[{"block":"OT","start":"06:00","end":"10:00","what":"w"}],"day":"weekday"}"#,
        )
        .unwrap();
        assert!(o.picker()[0].products.is_empty(), "the flat products list is no longer read");
        assert_eq!(o.schedule(), vec![ScheduleBlock { block: "OT".into(), start: "06:00".into(), end: "10:00".into(), what: "w".into(), stream: String::new() }],
                   "blocks feed only the NOW / NEXT strip");
    }

    #[test]
    fn schedule_rows_tolerate_junk() {
        let o: Options = serde_json::from_str(
            r#"{"blocks":["x", 3, null, {"block":"OT","start":"06:00","end":null,"what":"no end"},
                          {"block":" DW ","start":"fajr","end":"07:30","what":" Deep work ","stream":null}]}"#,
        )
        .unwrap();
        let rows = o.schedule();
        assert_eq!(rows.len(), 1, "non-objects and rows without an end are skipped: {rows:?}");
        assert_eq!((rows[0].block.as_str(), rows[0].what.as_str(), rows[0].stream.as_str()), ("DW", "Deep work", ""));
        let none: Options = serde_json::from_str(r#"{"blocks":null}"#).unwrap();
        assert!(none.schedule().is_empty());
    }

    #[test]
    fn duplicates_and_blank_slugs_are_dropped_and_order_is_kept() {
        let o: Options = serde_json::from_str(r#"{"streams":[{"slug":"b","name":"B"},{"slug":" ","name":"?"},{"slug":"a","name":"A"},{"slug":"b","name":"again"}]}"#).unwrap();
        assert_eq!(o.picker().iter().map(|s| s.value.as_str()).collect::<Vec<_>>(), ["b", "a"]);
    }

    #[test]
    fn nulls_and_missing_slugs_are_tolerated() {
        let o: Options = serde_json::from_str(r#"{"streams":null}"#).unwrap();
        assert!(o.picker().is_empty());
        let o: Options = serde_json::from_str(
            r#"{"streams":[{"slug":"kahf","name":null,"color":null,"products":null},
                           {"slug":"alisha","name":"Alisha Noor","products":[{"name":"No slug"},{"slug":"cart","name":null}]}]}"#,
        )
        .unwrap();
        let p = o.picker();
        assert_eq!(p[0].label, "kahf", "a null name falls back to the slug");
        assert!(p[0].products.is_empty());
        assert_eq!(p[1].products.iter().map(|x| (x.slug.as_str(), x.name.as_str())).collect::<Vec<_>>(), [("cart", "cart")], "a product without a slug is dropped");
    }

    #[test]
    fn junk_never_crashes() {
        for body in ["{}", r#"{"streams":[{}]}"#, r#"{"streams":[]}"#, r#"{"blocks":[{}]}"#] {
            let o: Options = serde_json::from_str(body).unwrap();
            assert!(o.picker().is_empty());
        }
    }
}
