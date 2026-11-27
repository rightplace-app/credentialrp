//! Helpers that reproduce what the TypeScript relied on: JavaScript
//! truthiness and stringification, `String(err)`, and the Zod params and
//! returns schemas of `defineMethod` (unknown keys dropped,
//! `METHOD_VALIDATION_FAILED` on a mismatch).

use rp_applet_guest::{Ctx, MethodError};
use serde_json::{json, Map, Value};

pub type R = Result<Value, MethodError>;

/// JavaScript truthiness of a JSON value.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0 && !f.is_nan()).unwrap_or(true),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `${value}` for a JSON value.
pub fn to_js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_owned(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else {
                let f = n.as_f64().unwrap_or(0.0);
                if f.fract() == 0.0 && f.abs() < 1e21 {
                    format!("{}", f as i128)
                } else {
                    format!("{f}")
                }
            }
        }
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| if item.is_null() { String::new() } else { to_js_string(item) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}

/// The message V8 raises for a property read on `null`.
pub fn null_read_message(prop: &str) -> String {
    format!("Cannot read properties of null (reading '{prop}')")
}

/// `ctx.invoke(cmd, args)` of the Node sidecar, through the command bridge.
pub fn invoke(ctx: &Ctx, cmd: &str, args: Value) -> R {
    Ok(ctx.op("core.invoke", json!({ "cmd": cmd, "args": args }))?)
}

pub fn validation(phase: &str) -> MethodError {
    MethodError::coded("METHOD_VALIDATION_FAILED", format!("Validation failed for {phase}"))
}

/// An integral JSON number as a JSON integer (`z.number().int()`).
fn integral(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.0e15).map(|f| f as i64)),
        _ => None,
    }
}

/// The Zod type of one field.
#[derive(Clone, Copy)]
pub enum Kind {
    /// `z.string()`
    Str,
    /// `z.string().min(1)`
    StrMin1,
    /// `z.boolean()`
    Bool,
    /// `z.number()`
    Num,
    /// `z.number().int()`
    Int,
    /// `z.enum([...])`
    Enum(&'static [&'static str]),
}

/// Whether the field may be absent or null.
#[derive(Clone, Copy)]
pub enum Need {
    Required,
    /// `.optional()`
    Optional,
    /// `.nullable().optional()`
    NullableOptional,
}

fn check_kind(kind: Kind, value: &Value) -> Option<Value> {
    match (kind, value) {
        (Kind::Str, Value::String(_)) | (Kind::Bool, Value::Bool(_)) | (Kind::Num, Value::Number(_)) => Some(value.clone()),
        (Kind::StrMin1, Value::String(s)) if !s.is_empty() => Some(value.clone()),
        (Kind::Int, v) => integral(v).map(|n| json!(n)),
        (Kind::Enum(options), Value::String(s)) if options.contains(&s.as_str()) => Some(value.clone()),
        _ => None,
    }
}

/// A `z.object({...})` over `fields`: reads the declared keys, drops the rest,
/// fails with `METHOD_VALIDATION_FAILED` on a mismatch.
pub fn parse_object(value: &Value, phase: &str, fields: &[(&str, Kind, Need)]) -> Result<Map<String, Value>, MethodError> {
    let Value::Object(src) = value else { return Err(validation(phase)) };
    let mut out = Map::new();
    for (key, kind, need) in fields {
        match (src.get(*key), need) {
            (None, Need::Required) => return Err(validation(phase)),
            (None, _) => {}
            (Some(Value::Null), Need::NullableOptional) => {
                out.insert((*key).to_owned(), Value::Null);
            }
            (Some(present), _) => match check_kind(*kind, present) {
                Some(checked) => {
                    out.insert((*key).to_owned(), checked);
                }
                None => return Err(validation(phase)),
            },
        }
    }
    Ok(out)
}

/// `{ resourceId: z.string() }` and nothing else.
pub fn resource_id_only(params: &Value) -> Result<Value, MethodError> {
    Ok(Value::Object(parse_object(params, "params", &[("resourceId", Kind::Str, Need::Required)])?))
}

/// `String(err)` for an `Error` thrown with `message`.
pub fn error_string(message: &str) -> String {
    format!("Error: {message}")
}
