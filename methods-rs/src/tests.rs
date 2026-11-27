//! TS-vs-Rust parity. `parity.json` was recorded by running the TypeScript
//! handlers (`../src/methods/*.ts`) against the real `host-ctx.ts` with a
//! recording transport (host operations, the `core.invoke` stand-in for
//! `ctx.invoke`, and the `search.index` and `log` operations of the DeepDive
//! push) that replays scripted replies. Each case is replayed here: the exact
//! host operations must match, and so must the result or the error message.
//! The timestamp of a `log` operation is checked for presence only.

use super::*;
use rp_applet_guest::testing::set_op_handler;
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

const APPLET_ID: &str = "@rightplace/credential";

fn ctx() -> Ctx {
    Ctx { applet_id: APPLET_ID.to_owned(), resource_id: Some("R1".to_owned()) }
}

#[test]
fn every_declared_method_is_exported() {
    let manifest: Value = serde_json::from_str(include_str!("../../applet.json")).unwrap();
    let prefix = format!("{APPLET_ID}.");
    let mut declared: Vec<String> =
        manifest["methods"].as_array().unwrap().iter().map(|m| m["name"].as_str().unwrap().trim_start_matches(&prefix).to_owned()).collect();
    let mut exported: Vec<String> = RP_METHOD_VERBS.iter().map(|v| (*v).to_owned()).collect();
    declared.sort();
    exported.sort();
    assert_eq!(declared, exported);
}

#[test]
fn bridge_commands_are_declared() {
    let manifest: Value = serde_json::from_str(include_str!("../../applet.json")).unwrap();
    let mut declared: Vec<&str> = manifest["portable"]["commands"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
    let source = format!("{}{}", include_str!("lib.rs"), include_str!("search.rs"));
    let mut used: Vec<&str> = source.split('"').filter(|s| s.starts_with("credential_store_")).collect();
    used.sort();
    used.dedup();
    declared.sort();
    assert_eq!(used, declared);
}

#[test]
fn replays_every_recorded_typescript_case() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("../parity.json")).unwrap();
    assert!(cases.len() >= 60);
    for case in cases {
        let name = case["name"].as_str().unwrap().to_owned();
        let verb = case["verb"].as_str().unwrap();
        let mut queues: HashMap<String, VecDeque<Value>> = HashMap::new();
        for (op, replies) in case["replies"].as_object().into_iter().flatten() {
            queues.insert(op.clone(), replies.as_array().unwrap().iter().cloned().collect());
        }
        let seen: Rc<RefCell<Vec<Value>>> = Rc::default();
        let seen_in = seen.clone();
        set_op_handler(move |op, params| {
            let mut params = params.clone();
            if op == "log" {
                let ts = params.as_object_mut().unwrap().remove("ts").expect("log carries a timestamp");
                assert!(ts.is_i64());
            }
            seen_in.borrow_mut().push(json!({ "name": op, "params": params }));
            let reply = queues.get_mut(op).and_then(VecDeque::pop_front).unwrap_or(Value::Null);
            match reply.get("$throw").and_then(Value::as_str) {
                Some(message) => Err(("failed".to_owned(), message.to_owned())),
                None => Ok(reply),
            }
        });
        let handler = RP_METHODS.iter().find(|(v, _)| *v == verb).unwrap().1;
        let outcome = handler(&ctx(), case["params"].clone());
        assert_eq!(Value::Array(seen.borrow().clone()), case["calls"], "{name}: host operations");
        match (&case["error"], outcome) {
            (Value::Null, Ok(result)) => assert_eq!(result, case["result"], "{name}: result"),
            (Value::Object(error), Err(err)) => {
                assert_eq!(Some(err.message.as_str()), error["message"].as_str(), "{name}: error");
                if let Some(code) = error["code"].as_str() {
                    assert_eq!(err.code.as_deref(), Some(code), "{name}: code");
                }
            }
            (expected, got) => panic!("{name}: expected {expected:?}, got {got:?}"),
        }
    }
}
