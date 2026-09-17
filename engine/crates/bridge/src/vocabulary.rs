//! `VOCABULARY.md`: the card DSL written out in prose, for a model to read.
//!
//! The compiler's prompt needs two things about the DSL — the JSON Schema, which
//! constrains what a model may emit, and a *readable list* of what each verb
//! means, which is what tells it which verb to reach for. The second is
//! generated from the first, here, so there is no second document to keep in
//! step: the `///` comments in `carddsl` are the only place any of this is
//! written, and `mtg-engine schema --vocabulary` is a view of them.
//!
//! # What it walks
//!
//! Every named type in the schema's `$defs`, in three shapes:
//!
//! - a **tagged enum** (`Effect`, `Condition`) comes out of schemars as a
//!   `oneOf` of objects, each with a `kind` whose `const` names the variant;
//!   that is one section with one entry per verb, its doc comment and its
//!   fields;
//! - a **plain string enum** (`Duration`, `Zone`) is a `oneOf` of string
//!   consts: one section, one line per value;
//! - a **struct** (`ObjectSelector`, `Printed`) is an object with `properties`:
//!   one section, one line per field.
//!
//! The order is the order a reader needs them in rather than alphabetical —
//! abilities, then verbs, then the things verbs point at — with whatever the
//! schema grows next falling in at the end, so a new type appears in the output
//! without anybody remembering to list it here.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use serde_json::Value;

/// The types worth reading first, in the order that makes the rest make sense.
///
/// Anything not named here still appears, after these and in alphabetical order:
/// a new type in the DSL must not be able to fall out of the vocabulary just
/// because nobody added it to a list.
const LEAD: &[&str] = &[
    "Ability",
    "Effect",
    "StaticEffect",
    "TriggerEvent",
    "ReplacementEvent",
    "Condition",
    "Amount",
    "Cost",
    "Ref",
    "TargetSpec",
    "ObjectSelector",
    "Affected",
    "Keyword",
    "Duration",
];

/// Write the whole vocabulary of a card, as Markdown.
#[must_use]
pub fn markdown(schema: &Value) -> String {
    let mut out = String::new();
    out.push_str("# Card DSL vocabulary\n\n");
    let _ = write!(
        out,
        "Schema version {}. Generated from the exported JSON Schema by \
         `mtg-engine schema --vocabulary`; the source of every line below is a `///` comment \
         in `engine/crates/carddsl`. Do not edit by hand.\n\n",
        carddsl::SCHEMA_VERSION
    );

    let Some(defs) = schema.get("$defs").and_then(Value::as_object) else {
        return out;
    };
    let named: BTreeSet<&str> = defs.keys().map(String::as_str).collect();
    let ordered = LEAD
        .iter()
        .copied()
        .filter(|name| named.contains(name))
        .chain(named.iter().copied().filter(|name| !LEAD.contains(name)));

    for name in ordered {
        let Some(definition) = defs.get(name) else { continue };
        out.push_str(&section(name, definition));
    }
    out
}

/// One type, in whichever of the three shapes it has.
fn section(name: &str, definition: &Value) -> String {
    let mut out = format!("## {name}\n\n");
    if let Some(description) = text(definition) {
        out.push_str(&description);
        out.push_str("\n\n");
    }
    match definition.get("oneOf").and_then(Value::as_array) {
        Some(variants) if variants.iter().any(|it| tag_of(it).is_some()) => {
            for variant in variants {
                out.push_str(&tagged_variant(variant));
            }
        }
        Some(variants) => out.push_str(&string_values(variants)),
        None => out.push_str(&fields(definition)),
    }
    out
}

/// One `kind` of a tagged enum: what it is, and what it takes.
fn tagged_variant(variant: &Value) -> String {
    let Some(tag) = tag_of(variant) else { return String::new() };
    let mut out = format!("### `{tag}`\n\n");
    if let Some(description) = text(variant) {
        out.push_str(&description);
        out.push_str("\n\n");
    }
    let body = fields(variant);
    out.push_str(&body);
    out
}

/// The values of a plain string enum, one per line.
fn string_values(variants: &[Value]) -> String {
    let mut out = String::new();
    for variant in variants {
        let Some(value) = variant.get("const").and_then(Value::as_str) else { continue };
        let description = text(variant).unwrap_or_default();
        let _ = writeln!(out, "- `\"{value}\"` — {description}");
    }
    out.push('\n');
    out
}

/// Every field of an object, `kind` excepted: it is the heading.
fn fields(definition: &Value) -> String {
    let Some(properties) = definition.get("properties").and_then(Value::as_object) else {
        return String::new();
    };
    let required: BTreeSet<&str> = definition
        .get("required")
        .and_then(Value::as_array)
        .map(|it| it.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();

    let mut out = String::new();
    for (field, schema) in properties {
        if field == "kind" {
            continue;
        }
        let optional = if required.contains(field.as_str()) { "" } else { "?" };
        let description = line(schema).unwrap_or_default();
        let _ = writeln!(out, "- `{field}{optional}`: {} — {description}", type_of(schema));
    }
    if !out.is_empty() {
        out.push('\n');
    }
    out
}

/// What a field holds, in as few words as the schema allows.
fn type_of(schema: &Value) -> String {
    if let Some(name) = reference_in(schema) {
        return format!("`{name}`");
    }
    if let Some(items) = schema.get("items") {
        return format!("list of {}", type_of(items));
    }
    // An optional field is `anyOf: [<it>, null]`, and what it holds is the
    // half that is not null.
    if let Some(any) = schema.get("anyOf").and_then(Value::as_array) {
        if let Some(inner) = any.iter().find(|it| it.get("type").is_none_or(|it| it != "null")) {
            return type_of(inner);
        }
    }
    match schema.get("type").and_then(Value::as_str) {
        Some(it) => format!("`{it}`"),
        None => "`any`".to_owned(),
    }
}

/// The name a `$ref` — or an `allOf` of one — points at.
fn reference_in(schema: &Value) -> Option<&str> {
    let direct = schema.get("$ref").and_then(Value::as_str);
    let wrapped = schema
        .get("allOf")
        .and_then(Value::as_array)
        .and_then(|it| it.first())
        .and_then(|it| it.get("$ref"))
        .and_then(Value::as_str);
    direct.or(wrapped)?.rsplit('/').next()
}

/// The `kind` const of a tagged-enum variant.
fn tag_of(variant: &Value) -> Option<&str> {
    variant.get("properties")?.get("kind")?.get("const")?.as_str()
}

/// A description, as one paragraph of Markdown.
///
/// The `///` comments are wrapped to 100 columns for Rust, and a hard wrap in
/// Markdown is a line break nobody asked for, so the paragraphs are unwrapped on
/// the way out — the blank lines between them survive, and they are the only
/// structure a doc comment has.
fn text(schema: &Value) -> Option<String> {
    let description = schema.get("description")?.as_str()?;
    let unwrapped: Vec<String> = description
        .split("\n\n")
        .map(|paragraph| paragraph.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    Some(unwrapped.join("\n\n"))
}

/// The same, as a single line.
///
/// A field is one bullet in a list, and a doc comment that runs to two
/// paragraphs would otherwise end the list halfway through it. Nothing is
/// dropped — the paragraphs are joined, because the second one is usually the
/// sentence that explains why the field exists.
fn line(schema: &Value) -> Option<String> {
    Some(text(schema)?.replace("\n\n", " "))
}

#[cfg(test)]
mod tests {
    use super::markdown;

    /// The vocabulary of the card DSL, as the subcommand prints it.
    fn vocabulary() -> String {
        markdown(&carddsl::schema())
    }

    #[test]
    fn every_verb_of_the_dsl_is_in_it() {
        let text = vocabulary();
        for verb in ["dealDamage", "createToken", "forEach", "unlessPays", "loseAllAbilities"] {
            assert!(text.contains(&format!("### `{verb}`")), "no section for {verb}");
        }
    }

    #[test]
    fn a_verb_carries_its_fields_and_what_they_mean() {
        let text = vocabulary();
        assert!(text.contains("Deal damage to a creature"), "the doc comment travels");
        assert!(text.contains("- `target`: `Ref` — What is dealt damage."), "{text}");
        // An optional field is marked as one, so a model is not told to send it.
        assert!(text.contains("- `otherwise?`"), "an optional field is marked");
    }

    #[test]
    fn the_triggers_and_replacements_are_in_it_too() {
        let text = vocabulary();
        assert!(text.contains("## TriggerEvent"));
        assert!(text.contains("### `entersBattlefield`"));
        assert!(text.contains("## ReplacementEvent"));
        assert!(text.contains("### `wouldDie`"));
    }

    #[test]
    fn a_plain_string_enum_lists_its_values() {
        let text = vocabulary();
        assert!(text.contains("- `\"endOfTurn\"` — Until the cleanup step"), "{text}");
    }

    #[test]
    fn the_leading_types_come_first_and_the_rest_still_come() {
        let text = vocabulary();
        let ability = text.find("## Ability").expect("Ability is in it");
        let effect = text.find("## Effect").expect("Effect is in it");
        let printed = text.find("## Printed").expect("and so is everything else");
        assert!(ability < effect, "abilities are read before verbs");
        assert!(effect < printed, "and verbs before the printed half of a card");
    }
}
