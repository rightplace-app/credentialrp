//! `@rightplace/credential` methods in Rust (profile `portable-wasm-v1`).
//!
//! A port of the Node sidecar methods in `../src/methods/`. Every Tauri command
//! the sidecar reached with `ctx.invoke(cmd, args)` goes through the
//! `core.invoke` command bridge (desktop-design.md section 23.1) with the same
//! args object; the commands are declared in `applet.json` `portable.commands`.
//! The DeepDive push (`ctx.sdk.search.index`) is the `search.index` operation.
//!
//! The Zod params and returns schemas of the TypeScript dropped unknown keys
//! before the body ran and after it returned, so the args and results here
//! contain only the keys the schemas declare.

mod search;
mod support;

use rp_applet_guest::Ctx;
use search::push_store_to_search;
use serde_json::{json, Value};
use support::{invoke, null_read_message, parse_object, resource_id_only, to_js_string, truthy, validation, Kind, Need, R};

rp_applet_guest::methods! {
    storeStatus => store_status,
    openStore => open_store,
    lockStore => lock_store,
    listEntries => list_entries,
    putEntry => put_entry,
    getSecret => get_secret,
    deleteEntry => delete_entry,
    setVaultWrap => set_vault_wrap,
    getResourceContext => get_resource_context,
}

const STATUS_FIELDS: &[(&str, Kind, Need)] = &[
    ("initialized", Kind::Bool, Need::Required),
    ("mode", Kind::Enum(&["standard", "vault"]), Need::Required),
    ("open", Kind::Bool, Need::Required),
    ("vaultState", Kind::Enum(&["unlocked", "locked", "not_setup"]), Need::Required),
    ("entryCount", Kind::Int, Need::NullableOptional),
    ("name", Kind::Str, Need::Required),
    ("description", Kind::Str, Need::Required),
];

const ENTRY_META_FIELDS: &[(&str, Kind, Need)] = &[
    ("id", Kind::Str, Need::Required),
    ("name", Kind::Str, Need::Required),
    ("username", Kind::Str, Need::NullableOptional),
    ("description", Kind::Str, Need::NullableOptional),
    ("createdAt", Kind::Num, Need::Required),
    ("updatedAt", Kind::Num, Need::Required),
    ("lastUsedAt", Kind::Num, Need::NullableOptional),
];

/// The resource id of already validated params.
fn resource_id_of(args: &Value) -> String {
    args["resourceId"].as_str().unwrap_or_default().to_owned()
}

/// `StatusSchema.parse(value)` on a result.
fn status_result(value: &Value) -> R {
    Ok(Value::Object(parse_object(value, "returns", STATUS_FIELDS)?))
}

fn store_status(ctx: &Ctx, params: Value) -> R {
    let args = resource_id_only(&params)?;
    status_result(&invoke(ctx, "credential_store_status", args)?)
}

fn open_store(ctx: &Ctx, params: Value) -> R {
    let args = resource_id_only(&params)?;
    let status = invoke(ctx, "credential_store_open", args.clone())?;
    // Backfill / self-heal the DeepDive index: openStore runs at every page
    // mount. Best-effort; never fails.
    push_store_to_search(ctx, &resource_id_of(&args));
    status_result(&status)
}

fn lock_store(ctx: &Ctx, params: Value) -> R {
    let args = resource_id_only(&params)?;
    invoke(ctx, "credential_store_lock", args)
}

fn list_entries(ctx: &Ctx, params: Value) -> R {
    let args = resource_id_only(&params)?;
    match invoke(ctx, "credential_store_list", args) {
        Ok(items) => {
            let Value::Array(entries) = &items else { return Err(validation("returns")) };
            let items = entries
                .iter()
                .map(|entry| parse_object(entry, "returns", ENTRY_META_FIELDS).map(Value::Object))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({ "ok": true, "items": items }))
        }
        Err(err) => {
            if err.message.contains("vault_locked") || err.message.contains("vault_not_setup") {
                let error = if err.message.contains("not_setup") { "vault_not_setup" } else { "vault_locked" };
                Ok(json!({ "ok": false, "error": error, "items": [] }))
            } else {
                Err(err.into())
            }
        }
    }
}

fn put_entry(ctx: &Ctx, params: Value) -> R {
    let mut args = parse_object(&params, "params", &[("resourceId", Kind::Str, Need::Required)])?;
    let entry = match params.get("entry") {
        Some(entry) => parse_object(
            entry,
            "params",
            &[
                ("id", Kind::Str, Need::Optional),
                ("name", Kind::StrMin1, Need::Required),
                ("username", Kind::Str, Need::NullableOptional),
                ("secret", Kind::Str, Need::NullableOptional),
                ("description", Kind::Str, Need::NullableOptional),
            ],
        )?,
        None => return Err(validation("params")),
    };
    args.insert("entry".into(), Value::Object(entry));
    let args = Value::Object(args);
    let created = invoke(ctx, "credential_store_put", args.clone())?;
    push_store_to_search(ctx, &resource_id_of(&args));
    let fields: &[(&str, Kind, Need)] = &[("id", Kind::Str, Need::Required), ("created", Kind::Bool, Need::Required)];
    Ok(Value::Object(parse_object(&created, "returns", fields)?))
}

fn get_secret(ctx: &Ctx, params: Value) -> R {
    let args = Value::Object(parse_object(
        &params,
        "params",
        &[("resourceId", Kind::Str, Need::Required), ("entryId", Kind::Str, Need::Required)],
    )?);
    let secret = invoke(ctx, "credential_store_get_secret", args)?;
    let fields: &[(&str, Kind, Need)] = &[("secret", Kind::Str, Need::Required)];
    Ok(Value::Object(parse_object(&secret, "returns", fields)?))
}

fn delete_entry(ctx: &Ctx, params: Value) -> R {
    let args = Value::Object(parse_object(
        &params,
        "params",
        &[("resourceId", Kind::Str, Need::Required), ("entryId", Kind::Str, Need::Required)],
    )?);
    let result = invoke(ctx, "credential_store_delete", args.clone())?;
    // Re-push the surviving snapshot; `replace` drops the deleted entry's
    // stale search row.
    push_store_to_search(ctx, &resource_id_of(&args));
    Ok(result)
}

fn set_vault_wrap(ctx: &Ctx, params: Value) -> R {
    let args = Value::Object(parse_object(
        &params,
        "params",
        &[("resourceId", Kind::Str, Need::Required), ("enabled", Kind::Bool, Need::Required)],
    )?);
    let status = invoke(ctx, "credential_store_set_wrap", args.clone())?;
    // The helper reads the fresh mode itself.
    push_store_to_search(ctx, &resource_id_of(&args));
    status_result(&status)
}

/// `value.<key>` of JavaScript: a read on `null` throws, a missing key is
/// `undefined` (`None`).
fn prop<'a>(value: &'a Value, key: &str) -> Result<Option<&'a Value>, String> {
    if value.is_null() {
        return Err(null_read_message(key));
    }
    Ok(value.as_object().and_then(|o| o.get(key)))
}

/// `${value}` where a missing value prints `undefined`.
fn js_text(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_owned(), to_js_string)
}

fn is_truthy(value: Option<&Value>) -> bool {
    value.is_some_and(truthy)
}

fn get_resource_context(ctx: &Ctx, params: Value) -> R {
    let args = parse_object(
        &params,
        "params",
        &[("resourceId", Kind::Str, Need::Required), ("projectId", Kind::Str, Need::Optional), ("folderPath", Kind::Str, Need::Optional)],
    )?;
    let resource_id = args["resourceId"].as_str().unwrap_or_default().to_owned();
    let mut lines: Vec<String> = vec!["# Credential store".into(), String::new()];
    if let Err(message) = describe(ctx, &resource_id, &mut lines) {
        lines.push(format!("_Store unavailable: {message}_"));
    }
    Ok(json!({ "markdown": format!("{}\n", lines.join("\n")) }))
}

/// The body of the TypeScript `try`; an `Err` is the thrown message.
fn describe(ctx: &Ctx, resource_id: &str, lines: &mut Vec<String>) -> Result<(), String> {
    let status = invoke(ctx, "credential_store_status", json!({ "resourceId": resource_id })).map_err(|e| e.message)?;
    let name = prop(&status, "name")?;
    let description = prop(&status, "description")?;
    let suffix = if is_truthy(description) { format!(" \u{2014} {}", js_text(description)) } else { String::new() };
    lines.push(format!("**{}**{suffix}", js_text(name)));
    lines.push(String::new());
    let mode = prop(&status, "mode")?;
    let vault = mode.and_then(Value::as_str) == Some("vault");
    lines.push(format!("- **protection:** {}", if vault { "Access Vault (unlock required)" } else { "standard (account key)" }));
    let state = if is_truthy(prop(&status, "open")?) {
        "open"
    } else if is_truthy(prop(&status, "initialized")?) {
        "closed"
    } else {
        "not initialized yet"
    };
    lines.push(format!("- **state:** {state}"));
    if vault && prop(&status, "vaultState")?.and_then(Value::as_str) != Some("unlocked") {
        lines.push(String::new());
        lines.push("_Vault is locked \u{2014} entries unavailable until the user unlocks the Access Vault._".into());
        return Ok(());
    }
    let items = invoke(ctx, "credential_store_list", json!({ "resourceId": resource_id })).map_err(|e| e.message)?;
    if items.is_null() {
        return Err(null_read_message("length"));
    }
    let Value::Array(items) = items else {
        lines.push("- **entries:** undefined".into());
        lines.push(String::new());
        return Err("items.slice is not a function or its return value is not iterable".into());
    };
    lines.push(format!("- **entries:** {}", items.len()));
    lines.push(String::new());
    for item in items.iter().take(50) {
        let id = prop(item, "id")?;
        let name = prop(item, "name")?;
        let username = prop(item, "username")?;
        let description = prop(item, "description")?;
        let user = if is_truthy(username) { format!(" ({})", js_text(username)) } else { String::new() };
        let detail = if is_truthy(description) { format!(" \u{2014} {}", js_text(description)) } else { String::new() };
        lines.push(format!("- `{}` **{}**{user}{detail}", js_text(id), js_text(name)));
    }
    if items.len() > 50 {
        lines.push(format!("- \u{2026}and {} more", items.len() - 50));
    }
    lines.push(String::new());
    lines.push(
        "_Metadata only. Secrets require `@rightplace/credential.getSecret` (off by default, automation-only) or the store UI._".into(),
    );
    Ok(())
}

#[cfg(test)]
mod tests;
