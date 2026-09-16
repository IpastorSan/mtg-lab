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

mod casting;
mod fizzling;
mod layering;
mod mana;
mod state_based;
mod support;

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
