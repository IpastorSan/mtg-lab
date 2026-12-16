//! The rules corpus: one test per rule, named after the rule it checks.
//!
//! These are the engine's real specification. `tests/game.rs` checks that a
//! whole game runs; these check that it runs *correctly*, one Comprehensive
//! Rules number at a time, so that a failure names the rule that broke rather
//! than "something about turn six".
//!
//! Every test drives the game the way a pilot does — option ids in, decisions
//! out — over the hand-written cards in `tests/fixtures`. The one thing they
//! reach past the API for is putting a board together, because the scenario DSL
//! that will do it properly is MTG-18; [`support::Table`] keeps that in one
//! place.

mod activation_limits;
mod casting;
mod combat_damage;
mod combat_declaration;
mod costs;
mod damage_source;
mod damage_triggers;
mod fizzling;
mod keywords;
mod last_known;
mod layering;
mod library_reveals;
mod library_top;
mod made_tokens;
mod mana;
mod modes;
mod piles;
mod replacements;
mod selectors;
mod state_based;
mod static_rules;
mod support;
mod token_copies;
mod triggers;
mod turn_structure;
mod up_to;

/// The fixtures are cards, so they have to be cards the engine would load.
///
/// Without this, a fixture with a reference the DSL calls illegal would still
/// make its test pass, and the test would be checking a card no compiler could
/// ever produce.
#[test]
fn every_fixture_is_a_card_the_dsl_would_accept() {
    for (key, card) in support::fixtures() {
        let violations = carddsl::validate(&card);
        assert!(violations.is_empty(), "{key}: {violations:?}");
    }
}

/// And a card spelled the way Rust spells one.
///
/// The fixtures are prettier-ignored so that they stay byte-identical to what
/// `carddsl::to_canonical_json` writes; this is what keeps that true when one is
/// added by hand.
#[test]
fn every_fixture_is_written_the_way_rust_writes_a_card() {
    for (key, source) in support::fixture_sources() {
        let card: carddsl::CardDef = serde_json::from_str(&source).expect("a fixture parses");
        assert_eq!(carddsl::to_canonical_json(&card), source, "{key} is not in canonical form");
    }
}
