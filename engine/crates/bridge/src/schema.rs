//! The four schemas that are the contract with TypeScript.
//!
//! `mtg-engine schema` and the bridge's `schema` method print the same bundle,
//! and `pnpm engine-client gen-types` turns it into the types in
//! `packages/engine-client/src/generated/`. One command, four schemas, because
//! they are one contract: a `Decision` a pilot sends has to fit the
//! `DecisionRequest` it answers, and a `CardDef` the compiler writes has to be
//! what a `PlayerView` later names.
//!
//! Each entry is a **standalone** JSON Schema with its own `$defs`, rather than
//! one document with four roots. That is what `json-schema-to-typescript` and
//! `ajv` each want handed to them, and the duplication costs a few kilobytes of
//! a generated file nobody reads.

use engine::{Decision, DecisionRequest, PlayerView};
use schemars::JsonSchema;
use serde_json::{Value, json};

/// The `$id` of the bundle, versioned alongside the DSL it carries.
const BUNDLE_ID_PREFIX: &str = "urn:mtg-lab:bridge:schemas:v";

/// Every schema the TypeScript half generates from.
#[must_use]
pub fn bundle() -> Value {
    json!({
        "$id": format!("{BUNDLE_ID_PREFIX}{}", carddsl::SCHEMA_VERSION),
        "schemaVersion": carddsl::SCHEMA_VERSION,
        "cardDef": carddsl::schema(),
        "playerView": schema_for::<PlayerView>(),
        "decisionRequest": schema_for::<DecisionRequest>(),
        "decision": schema_for::<Decision>(),
    })
}

/// One engine type's schema, built the way `carddsl` builds its own.
fn schema_for<T: JsonSchema>() -> Value {
    carddsl::schema_generator().into_root_schema_for::<T>().to_value()
}

#[cfg(test)]
mod tests {
    use super::bundle;

    #[test]
    fn the_bundle_holds_a_standalone_schema_for_each_half_of_the_protocol() {
        let bundle = bundle();
        assert_eq!(
            bundle["$id"],
            format!("urn:mtg-lab:bridge:schemas:v{}", carddsl::SCHEMA_VERSION)
        );
        for (key, title) in [
            ("cardDef", "CardDef"),
            ("playerView", "PlayerView"),
            ("decisionRequest", "DecisionRequest"),
            ("decision", "Decision"),
        ] {
            assert_eq!(bundle[key]["title"], title, "{key} is not the schema of {title}");
        }
    }

    #[test]
    fn a_decision_request_names_every_kind_the_engine_can_ask() {
        let bundle = bundle();
        let json = serde_json::to_string(&bundle["decisionRequest"]).expect("it serialises");
        for kind in ["priority", "mulligan", "bottomCards", "declareAttackers", "chooseTargets"] {
            assert!(json.contains(&format!("\"{kind}\"")), "the schema is missing {kind}");
        }
    }

    #[test]
    fn no_schema_carries_a_format_keyword_ajv_would_refuse() {
        let json = serde_json::to_string(&bundle()).expect("the bundle serialises");
        assert!(!json.contains("\"format\""), "a schema still has a format keyword");
    }
}
