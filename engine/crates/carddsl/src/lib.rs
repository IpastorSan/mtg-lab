//! The card DSL: the data every compiled card is expressed in.
//!
//! This crate owns the [`CardDef`] / [`Ability`] / [`Effect`] type tree, the
//! JSON Schema exported from it (`mtg-engine schema`), and the strict validation
//! a card must pass before a game will load it. It describes rules, it never
//! runs them — `engine` interprets these types and `packages/cards` generates
//! them, so this crate is the seam between the Rust and TypeScript halves of the
//! repo.
//!
//! # Rust idiom this crate leans on: data-carrying enums
//!
//! An ability is not a trait object or a string parsed at runtime; it is one
//! `enum Ability { Keyword(..), Spell(..), Triggered(..), .. }`. In type theory
//! that is a *sum type*: a value is exactly one of the listed shapes, and it
//! carries the data that shape needs and no other. The set of things a card can
//! do is therefore closed and known at compile time, so every `match` in the
//! interpreter must handle every variant or the build fails. That is how a
//! missing DSL verb announces itself, instead of becoming a silent no-op at the
//! table.
//!
//! # How that shape reaches JSON
//!
//! Every enum whose variants carry data is `#[serde(tag = "kind")]`, so a value
//! is a flat object with a discriminator:
//!
//! ```json
//! { "kind": "dealDamage", "target": { "kind": "target", "index": 0 }, "amount": { "kind": "const", "value": 3 } }
//! ```
//!
//! rather than the `{"dealDamage": {..}}` wrapper serde would use by default.
//! One well-known key names the variant, which is what a JSON Schema `oneOf`
//! discriminates on and what an LLM finds easiest to produce. Enums whose
//! variants carry *no* data ([`Duration`], [`Zone`], [`Color`]) stay plain
//! strings — a `kind` wrapper around a single word buys nothing.
//!
//! Each data-carrying variant wraps one named struct (`Spell(SpellAbility)`)
//! instead of declaring its fields inline. That is not ceremony: serde only
//! honours `deny_unknown_fields` on a struct, so this is what makes the strict
//! part below actually strict, and it gives every variant a documented type the
//! rest of the engine can name.
//!
//! # Why `deny_unknown_fields` matters here
//!
//! Most of these files are written by a language model. A model that half-knows
//! Magic will happily produce `"lifelink": true` on a damage effect, or spell a
//! field `dmg`, and by default serde ignores what it does not recognise — the
//! card would load, look right in review, and simply not do that part. Denying
//! unknown fields turns every such near-miss into a loud parse failure at
//! compile time, which lands the card in `data/cards/gaps/` where it can be
//! counted. Together with the closed `kind` lists, the only way to say something
//! this DSL cannot express is [`ability::UnsupportedAbility`] — and that is the
//! point: gaps are data, not surprises.

// The DSL is plain data: a card is deserialised once into the card index and
// then only read, never copied in a loop. Boxing every selector to even out the
// enum variants would buy nothing and would make the tree harder to read and to
// build, which is the opposite of what this crate is for.
#![allow(clippy::large_enum_variant)]

pub mod ability;
pub mod amount;
pub mod card;
pub mod condition;
pub mod cost;
pub mod duration;
pub mod effect;
pub mod keyword;
pub mod scenario;
pub mod selector;
pub mod static_effect;
pub mod token;
pub mod trigger;
pub mod validate;

pub use crate::ability::Ability;
pub use crate::amount::{Amount, CompareOp, Comparison, CounterKind};
pub use crate::card::{CardDef, CardType, Color, Meta, Printed, Supertype, Support, SupportStatus};
pub use crate::condition::Condition;
pub use crate::cost::Cost;
pub use crate::duration::Duration;
pub use crate::effect::Effect;
pub use crate::keyword::Keyword;
pub use crate::scenario::Scenario;
pub use crate::selector::{Affected, ObjectSelector, PlayerSelector, Ref, TargetSpec, Zone};
pub use crate::static_effect::StaticEffect;
pub use crate::token::TokenDef;
pub use crate::trigger::{ReplacementEvent, TriggerEvent};
pub use crate::validate::{Violation, validate};

/// Version of the DSL these types describe.
///
/// It is part of the compiler cache key, so bumping it invalidates every
/// compiled card and forces a recompile against the new shape. Every card file
/// repeats it in `meta.schemaVersion`, and [`validate`] rejects a mismatch.
pub const SCHEMA_VERSION: u32 = 2;

/// The `$id` of the exported schema, versioned so a consumer can tell which DSL
/// it was handed. A URN rather than a URL: it identifies, it is not meant to be
/// fetched.
const SCHEMA_ID_PREFIX: &str = "urn:mtg-lab:carddsl:card-def:v";

/// Whether a flag is still at its default of `false`.
///
/// Named for `skip_serializing_if`, which is what every `off unless the card
/// says so` flag in this crate uses it for. Writing `"tapped": false` on every
/// token a card makes would bury the fields that mean something under the ones
/// that do not, and `#[serde(default)]` puts the flag back on the way in — so
/// the file stays readable and nothing is lost.
#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde hands this a reference")]
fn is_false(flag: &bool) -> bool {
    !*flag
}

/// The JSON Schema of [`CardDef`], as `mtg-engine schema` prints it.
///
/// This is the contract the TypeScript side compiles cards against and feeds to
/// the model as a structured-output schema, so the `///` documentation on these
/// types is not decoration: it travels with the schema as `description` and
/// becomes the vocabulary the compiler is taught.
#[must_use]
pub fn schema() -> serde_json::Value {
    let mut schema = root_schema_for::<CardDef>();
    if let Some(object) = schema.as_object_mut() {
        object.insert(
            "$id".to_owned(),
            serde_json::Value::String(format!("{SCHEMA_ID_PREFIX}{SCHEMA_VERSION}")),
        );
    }
    schema
}

/// The JSON Schema of one exported type, built the one way this repo builds them.
///
/// The bridge exports the view and decision types the same way this crate
/// exports [`CardDef`] (`mtg-engine schema` prints all four), and they go to the
/// same consumers, so they have to come out of the same settings — see
/// [`drop_numeric_format`] and [`title_definitions`] for what each of those
/// consumers would otherwise do with them.
///
/// `RemoveRefSiblings` is the third: a `#[serde(tag = "kind")]` variant comes out
/// as a `$ref` to the struct it wraps *plus* the `kind` that discriminates it,
/// which draft 2020-12 allows and older tooling reads as only one of the two —
/// `json-schema-to-typescript` keeps the `kind` and silently drops everything the
/// reference pointed at. The transform says the same thing as an `allOf`, which
/// every consumer reads the same way. Doing it here rather than in the generator
/// is what keeps the exported schema and the generated types the same document.
#[must_use]
pub fn root_schema_for<T: schemars::JsonSchema>() -> serde_json::Value {
    let generator = schemars::generate::SchemaSettings::default()
        .with_transform(schemars::transform::RecursiveTransform(drop_numeric_format))
        // `default()` rather than the unit value: the type is `#[non_exhaustive]`,
        // so only its own crate may name it directly.
        .with_transform(schemars::transform::RemoveRefSiblings::default())
        .into_generator();
    let mut schema = generator.into_root_schema_for::<T>().to_value();
    title_definitions(&mut schema);
    schema
}

/// Give every entry in `$defs` its own name as a `title`.
///
/// schemars files each named type under `$defs` but leaves it untitled, and a
/// title is how a consumer learns what to *call* it. Without one,
/// `json-schema-to-typescript` inlines each definition wherever it is used:
/// `Effect` becomes an anonymous shape repeated in a dozen places, and the DSL's
/// honest recursion (an `if` effect holds effects) either explodes into a
/// 260 kB file or overflows the generator's stack. With one, the generated file
/// is a named interface per type, recursion included — which is also what makes
/// the generated code reviewable in a diff.
fn title_definitions(schema: &mut serde_json::Value) {
    let Some(definitions) = schema.get_mut("$defs").and_then(serde_json::Value::as_object_mut)
    else {
        return;
    };
    for (name, definition) in definitions {
        if let Some(object) = definition.as_object_mut() {
            object.entry("title").or_insert_with(|| serde_json::Value::String(name.clone()));
        }
    }
}

/// Drop the `"format": "uint32"` hint schemars puts on an integer field.
///
/// It is not a JSON Schema format, and both consumers of this schema refuse what
/// they do not recognise: `ajv` in strict mode will not compile a schema
/// carrying an unknown format, and a model's structured-output mode rejects
/// keywords outside the subset it implements. What it describes — that a number
/// fits in 32 bits — is not a fact about Magic anybody needs, and `minimum: 0`
/// survives, so nothing is lost.
///
/// Applied through schemars' own `Transform` hook, which walks every subschema
/// it generated, rather than by re-walking the finished JSON ourselves.
///
/// `type` is a string for a plain field and a *list* for an optional one —
/// `Option<u32>` comes out as `["integer", "null"]` — and both spellings carry
/// the same format hint, so both are checked. Reading only the string arm let
/// the first optional number through, and what caught it was the gate that says
/// the whole bundle has a format keyword in it somewhere.
fn drop_numeric_format(schema: &mut schemars::Schema) {
    let Some(kind) = schema.get("type") else { return };
    let is_number =
        is_number_name(kind) || kind.as_array().is_some_and(|it| it.iter().any(is_number_name));
    if is_number {
        schema.remove("format");
    }
}

/// Whether a `type` value, or one entry of a `type` list, names a number.
fn is_number_name(value: &serde_json::Value) -> bool {
    matches!(value.as_str(), Some("integer" | "number"))
}

/// Render a card the one way every card file on disk is written.
///
/// Two-space pretty JSON with a trailing newline, fields in declaration order.
/// Having exactly one spelling is what lets a test re-serialise a file and
/// compare it byte for byte, which catches a field the DSL silently dropped.
///
/// # Panics
///
/// Never in practice: a `CardDef` contains no map with non-string keys and no
/// float, which are the only ways `serde_json` can refuse to serialise a value.
#[must_use]
pub fn to_canonical_json(def: &CardDef) -> String {
    let mut json = serde_json::to_string_pretty(def).expect("a CardDef always serialises");
    json.push('\n');
    json
}

#[cfg(test)]
mod tests {
    use super::{SCHEMA_VERSION, SupportStatus, schema};

    #[test]
    fn only_fully_supported_cards_are_playable() {
        assert!(SupportStatus::Supported.is_playable());
        assert!(!SupportStatus::Partial.is_playable());
        assert!(!SupportStatus::Unsupported.is_playable());
        assert!(!SupportStatus::NeedsReview.is_playable());
    }

    #[test]
    fn the_schema_is_a_versioned_object_schema_for_a_card() {
        let schema = schema();
        assert_eq!(schema["$id"], format!("urn:mtg-lab:carddsl:card-def:v{SCHEMA_VERSION}"));
        assert_eq!(schema["title"], "CardDef");
        assert_eq!(schema["type"], "object");
        assert_eq!(schema["additionalProperties"], false);
    }

    #[test]
    fn every_definition_carries_its_own_name_as_a_title() {
        let schema = schema();
        let definitions = schema["$defs"].as_object().expect("the DSL has named types");
        assert!(definitions.contains_key("Effect"), "the recursive one above all");
        for (name, definition) in definitions {
            assert_eq!(definition["title"], name.as_str(), "{name} has no title");
        }
    }

    #[test]
    fn the_schema_carries_no_format_ajv_would_refuse() {
        let json = serde_json::to_string(&schema()).expect("the schema serialises");
        assert!(!json.contains("\"format\""), "the exported schema still has a format keyword");
    }
}
