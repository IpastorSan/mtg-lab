//! CR 613: what a permanent currently is, and what happens when that changes.

use carddsl::keyword::Keyword;

use crate::support::{THEM, Table, YOU};

const ANTHEM: &str = "fixture:anthem-of-champions";
const BEARS: &str = "fixture:grizzly-bears";
const CAPTAIN: &str = "fixture:veteran-captain";
const CROW: &str = "fixture:storm-crow";
const FOREST: &str = "fixture:forest";
const GROWTH: &str = "fixture:giant-growth";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

#[test]
fn a_creature_with_nothing_on_it_is_what_is_printed_on_it() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let crow = table.board(YOU, CROW);

    assert_eq!(table.pt(bears), (2, 2));
    let crow = engine::characteristics(&table.cards, &table.state, crow).expect("a fixture");
    assert_eq!((crow.power, crow.toughness), (1, 1));
    assert!(crow.has(&Keyword::Flying), "layer 6 starts from the printed keywords");
}

#[test]
fn an_anthem_pumps_the_creatures_its_controller_has() {
    let mut table = Table::new();
    let mine = table.board(YOU, BEARS);
    let theirs = table.board(THEM, BEARS);
    table.board(YOU, ANTHEM);

    assert_eq!(table.pt(mine), (3, 3), "creatures you control get +1/+1");
    assert_eq!(table.pt(theirs), (2, 2), "and nobody else's do");
}

#[test]
fn killing_the_anthem_takes_the_bonus_away_again() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let captain = table.board(YOU, CAPTAIN);
    table.hand(THEM, STRIKE);
    table.lands(THEM, MOUNTAIN, 2);

    assert_eq!(table.pt(bears), (3, 3), "the captain pumps the rest of the team");
    assert_eq!(table.pt(captain), (2, 2), "and not itself: `other creatures`");

    // Their turn to act: pass, then burn the captain down.
    let strike = table.state.player(THEM).hand[0];
    table.pass().act(&engine::decision::cast_id(strike));
    table.target(captain).resolve();

    assert_eq!(table.zone(captain), Some(engine::state::Zone::Graveyard));
    assert_eq!(table.pt(bears), (2, 2), "a derived characteristic goes back on its own");
}

#[test]
fn a_pump_adds_to_an_anthem_and_wears_off_at_cleanup() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    table.board(YOU, ANTHEM);
    let growth = table.hand(YOU, GROWTH);
    table.lands(YOU, FOREST, 1);

    table.cast(growth).target(bears).resolve();
    // Layer 7c applies both modifiers in timestamp order; they add up, and
    // nothing in v0 *sets* power and toughness, so 7b never has an opinion.
    assert_eq!(table.pt(bears), (6, 6));

    table.next_turn();
    assert_eq!(table.pt(bears), (3, 3), "CR 514.2: `until end of turn` ends at cleanup");
    assert!(table.state.effects.is_empty(), "and the floating effect is gone with it");
}

#[test]
fn counters_are_layer_seven_d_on_top_of_everything_else() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    table.board(YOU, ANTHEM);
    table.state.object_mut(bears).counters.push(engine::state::CounterStack {
        kind: carddsl::amount::CounterKind::PlusOnePlusOne,
        count: 2,
    });

    assert_eq!(table.pt(bears), (5, 5), "2/2, +1/+1 from the anthem, +2/+2 in counters");
}
