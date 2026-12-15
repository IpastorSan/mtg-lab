//! What the example cards are for.
//!
//! `examples/` holds one hand-written card per shape the v0 DSL can express, and
//! this is the test that keeps them honest: each file must parse, validate, and
//! serialise back to exactly the bytes on disk. That last step is the one that
//! catches the quiet failure — a field the types no longer have is simply
//! dropped on the way back out, so a card that "loads fine" can have lost half
//! its meaning. Comparing bytes makes that impossible to miss.
//!
//! They are also the fixtures the TypeScript compiler and the engine's own tests
//! will read, so this directory is the worked-example half of the schema: the
//! `///` docs say what a field means, these say what one looks like.

use std::fs;
use std::path::PathBuf;

use carddsl::ability::Ability;
use carddsl::{CardDef, to_canonical_json, validate};

/// Every example card, sorted by file name.
fn examples() -> Vec<(PathBuf, String)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("examples");
    let mut paths: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("the examples directory exists")
        .map(|entry| entry.expect("the directory is readable").path())
        .filter(|path| path.extension().is_some_and(|it| it == "json"))
        .collect();
    paths.sort();
    assert!(!paths.is_empty(), "no example cards in {}", dir.display());

    paths
        .into_iter()
        .map(|path| {
            let source = fs::read_to_string(&path).expect("the example is readable");
            (path, source)
        })
        .collect()
}

#[test]
fn every_example_parses_validates_and_serialises_back_byte_for_byte() {
    for (path, source) in examples() {
        let name = path.display();
        let card: CardDef =
            serde_json::from_str(&source).unwrap_or_else(|error| panic!("{name}: {error}"));

        let violations = validate(&card);
        assert!(violations.is_empty(), "{name}: {violations:?}");
        assert_eq!(to_canonical_json(&card), source, "{name} is not in canonical form");
    }
}

#[test]
fn the_examples_cover_the_shapes_the_dsl_can_express() {
    let names: Vec<String> = examples()
        .into_iter()
        .map(|(path, _)| path.file_stem().expect("a file name").to_string_lossy().into_owned())
        .collect();

    assert_eq!(
        names,
        [
            // a modal spell: two modes, each with its own target
            "abrade",
            // an anthem: a static effect over a selector
            "anthem-of-champions",
            // a spell with a target and a token
            "bake-into-a-pie",
            // a worked example: an optional additional cost read back as a condition
            "burst-lightning",
            // an enters trigger with a target, which may have nothing to point at
            "exclusion-mage",
            // a vanilla creature: no abilities at all
            "grizzly-bears",
            // an Aura: a keyword with a parameter plus two static effects
            "pacifism",
            // a trigger about the card itself: `self: true` on the event's selector
            "pulse-tracker",
            // keywords only, the compiler's fast path
            "serra-angel",
            // damage to any target
            "shock",
            // a token definition with an activated ability
            "token-food",
            // a worked example: a trigger that watches from two zones and targets
            "vengeful-bloodwitch",
        ]
    );
}

/// The four cards `docs/engine-design.md` works through by hand.
///
/// They are the acceptance test of the vocabulary: if one of them cannot be
/// said, the schema is short of something the design says it holds. Named here
/// rather than only sitting in the directory so that deleting one is a failing
/// test and not a quiet loss of coverage.
#[test]
fn the_worked_examples_of_the_design_doc_are_all_here() {
    let names: Vec<String> = examples()
        .into_iter()
        .map(|(path, _)| path.file_stem().expect("a file name").to_string_lossy().into_owned())
        .collect();
    for worked in ["pacifism", "bake-into-a-pie", "token-food", "vengeful-bloodwitch"] {
        assert!(names.iter().any(|it| it == worked), "the design doc works {worked} through");
    }
    assert!(names.iter().any(|it| it == "burst-lightning"));
}

#[test]
fn a_kind_the_dsl_does_not_have_is_refused() {
    let error = serde_json::from_str::<Ability>(r#"{"kind":"bogus","text":"whatever"}"#)
        .expect_err("an unknown kind must not parse");
    assert!(error.to_string().contains("unknown variant"), "{error}");
}

#[test]
fn a_field_the_dsl_does_not_have_is_refused() {
    let json = r#"{"kind":"keyword","text":"Flying","keyword":{"kind":"flying"},"reach":true}"#;
    let error = serde_json::from_str::<Ability>(json).expect_err("an unknown field must not parse");
    assert!(error.to_string().contains("unknown field"), "{error}");
}

#[test]
fn a_card_whose_effect_kind_was_tampered_with_is_refused() {
    let (_, source) = examples()
        .into_iter()
        .find(|(path, _)| path.ends_with("shock.json"))
        .expect("shock is one of the examples");
    let tampered = source.replace(r#""kind": "dealDamage""#, r#""kind": "Bogus""#);
    assert_ne!(tampered, source, "the tamper did not apply");

    serde_json::from_str::<CardDef>(&tampered).expect_err("an unknown kind must not parse");
}
