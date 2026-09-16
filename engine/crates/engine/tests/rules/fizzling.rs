//! CR 608.2b: a spell whose every target is gone does nothing at all.

use engine::state::Zone;

use crate::support::{THEM, Table, YOU};

const BEARS: &str = "fixture:grizzly-bears";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

#[test]
fn a_spell_whose_only_target_is_gone_is_removed_without_resolving() {
    let mut table = Table::new();
    let first = table.hand(YOU, STRIKE);
    let second = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 4);
    let bears = table.board(THEM, BEARS);

    // Both burn spells are aimed at the same 2/2, so the second one to resolve
    // finds nothing there.
    table.cast(first).target(bears);
    table.cast(second).target(bears);
    assert_eq!(table.state.zones.stack.len(), 2);

    table.resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "the first to resolve killed it");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Fizzled { .. })), "the other fizzled");
    assert_eq!(table.zone(first), Some(Zone::Graveyard), "and went to the graveyard anyway");
    assert_eq!(table.state.player(THEM).life, 20, "a fizzled spell damages nobody else");
    assert_eq!(table.state.player(YOU).life, 20);
}

#[test]
fn a_spell_with_a_target_that_is_still_there_resolves_as_normal() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(THEM, BEARS);

    table.cast(strike).target(bears).resolve();

    assert!(!table.saw(|it| matches!(it, engine::GameEvent::Fizzled { .. })));
    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "three damage on a 2/2");
}

#[test]
fn a_spell_that_targets_a_player_does_not_fizzle() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);

    table.cast(strike).target_player(THEM).resolve();

    assert_eq!(table.state.player(THEM).life, 17);
    assert!(!table.saw(|it| matches!(it, engine::GameEvent::Fizzled { .. })));
}
