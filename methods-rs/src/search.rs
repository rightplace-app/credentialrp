//! `searchPush.ts`: the DeepDive push. Makes a store's entry METADATA (name,
//! username, description) findable from the global search bar through the
//! `search.index` operation. Secrets never go near the index: the snapshot
//! comes from `credential_store_list` and nothing else. Vault-protected stores
//! are not indexed; their slice is cleared instead.

use crate::support::{error_string, invoke, null_read_message, truthy};
use rp_applet_guest::Ctx;
use serde_json::{json, Map, Value};

/// `(a ?? "").trim()` of the TypeScript for one keyword.
fn keyword(value: Option<&Value>) -> Result<String, String> {
    match value {
        Some(Value::String(s)) => Ok(s.trim().to_owned()),
        _ => Err("TypeError: k.trim is not a function".to_owned()),
    }
}

/// `entry.<key>` for a store entry; a null entry throws like JavaScript.
fn read<'a>(entry: &'a Value, key: &str) -> Result<Option<&'a Value>, String> {
    if entry.is_null() {
        return Err(format!("TypeError: {}", null_read_message(key)));
    }
    Ok(entry.as_object().and_then(|o| o.get(key)))
}

fn index(ctx: &Ctx, docs: Vec<Value>, resource_id: &str) -> Result<(), String> {
    ctx.op("search.index", json!({ "docs": docs, "replace": { "resourceId": resource_id, "types": ["entry"] } }))
        .map(|_| ())
        .map_err(|e| error_string(&e.message))
}

fn doc(entry: &Value, store_name: Option<&Value>, resource_id: &str) -> Result<Value, String> {
    // Store name as a secondary token so a store-qualified query ranks the
    // right store's entry.
    let username = read(entry, "username")?;
    let mut keywords = Vec::new();
    for candidate in [Some(username.filter(|v| !v.is_null()).cloned().unwrap_or_else(|| json!(""))), store_name.cloned()] {
        let trimmed = keyword(candidate.as_ref())?;
        if !trimmed.is_empty() {
            keywords.push(json!(trimmed));
        }
    }
    let mut out = Map::new();
    if let Some(id) = read(entry, "id")? {
        out.insert("id".into(), id.clone());
    }
    out.insert("type".into(), json!("entry"));
    let name = read(entry, "name")?;
    out.insert("title".into(), name.filter(|v| truthy(v)).cloned().unwrap_or_else(|| json!("(unnamed credential)")));
    if let Some(u) = username.filter(|v| truthy(v)) {
        out.insert("subtitle".into(), u.clone());
    }
    if let Some(d) = read(entry, "description")?.filter(|v| truthy(v)) {
        out.insert("body".into(), d.clone());
    }
    if !keywords.is_empty() {
        out.insert("keywords".into(), Value::Array(keywords));
    }
    out.insert("route".into(), json!(format!("/tab/resource/{resource_id}")));
    out.insert("resourceId".into(), json!(resource_id));
    out.insert("icon".into(), json!("KeyRound"));
    if let Some(updated) = read(entry, "updatedAt")?.filter(|v| v.is_number()) {
        out.insert("updatedAt".into(), updated.clone());
    }
    Ok(Value::Object(out))
}

fn push(ctx: &Ctx, resource_id: &str) -> Result<(), String> {
    let status = invoke(ctx, "credential_store_status", json!({ "resourceId": resource_id })).map_err(|e| error_string(&e.message))?;
    let mode = read(&status, "mode")?;
    if mode.and_then(Value::as_str) == Some("vault") {
        // An empty replace-push clears any rows indexed before protection was
        // turned on; it never touches the store itself.
        return index(ctx, Vec::new(), resource_id);
    }
    let entries = invoke(ctx, "credential_store_list", json!({ "resourceId": resource_id })).map_err(|e| error_string(&e.message))?;
    let entries = match entries {
        Value::Null => Vec::new(),
        Value::Array(items) => items,
        _ => return Err("TypeError: (entries ?? []).map is not a function".to_owned()),
    };
    let store_name = read(&status, "name")?;
    let docs = entries.iter().map(|entry| doc(entry, store_name, resource_id)).collect::<Result<Vec<_>, _>>()?;
    // Single call: a store holds a handful of entries; `replace` clears this
    // resource's stale rows before inserting the snapshot.
    index(ctx, docs, resource_id)
}

/// Replace-push a store's entry metadata into DeepDive (or clear its slice when
/// the store is vault-protected). Best-effort: it never fails, a search
/// failure must not fail the mutation that triggered it.
pub fn push_store_to_search(ctx: &Ctx, resource_id: &str) {
    if resource_id.is_empty() {
        return;
    }
    if let Err(message) = push(ctx, resource_id) {
        let _ = ctx.op(
            "log",
            json!({
                "level": "error",
                "message": "credential: search push failed",
                "data": { "err": message },
                "resourceId": resource_id,
                "ts": rp_applet_guest::now_ms() as i64,
            }),
        );
    }
}
