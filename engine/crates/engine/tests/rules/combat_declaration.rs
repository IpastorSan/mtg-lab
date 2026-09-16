//! CR 506–509: who may attack, who may block, and what stops them.

use engine::Decision;
use engine::decision::card_id;
use engine::state::Zone;

use crate::support::{THEM, Table, YOU};

const BEARS: &str = "fixture:grizzly-bears";
const CROW: &str = "fixture:storm-crow";
const KNIGHT: &str = "fixture:watchful-knight";
const PACIFISM: &str = "fixture:pacifism";
const PACK: &str = "fixture:snarling-pack";
const PLAINS: &str = "fixture:plains";
const RAIDER: &str = "fixture:reckless-raider";
const SPIDER: &str = "fixture:canopy-spider";
const WALL: &str = "fixture:barricade-wall";

#[test]
fn a_creature_that_arrived_this_turn_cannot_attack() {
    let mut table = Table::new();
    let settled = table.board(YOU, BEARS);
    let fresh = table.arrived(YOU, BEARS);

    assert_eq!(table.attackers_offered(), vec![card_id(settled)], "CR 302.6");
    assert!(table.refuses(&Decision::declare_attackers(&[(fresh, THEM)])));
}

#[test]
fn haste_lets_a_creature_attack_the_turn_it_arrives() {
    let mut table = Table::new();
    let raider = table.arrived(YOU, RAIDER);

    assert_eq!(table.attackers_offered(), vec![card_id(raider)], "CR 702.10b");

    table.attack(&[(raider, THEM)]).through_combat();
    assert_eq!(table.state.player(THEM).life, 18);
}

#[test]
fn a_tapped_creature_cannot_attack() {
    let mut table = Table::new();
    let ready = table.board(YOU, BEARS);
    let tapped = table.board(YOU, BEARS);
    table.state.object_mut(tapped).tapped = true;

    assert_eq!(table.attackers_offered(), vec![card_id(ready)], "CR 508.1a");
}

#[test]
fn defender_keeps_a_creature_at_home() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    table.board(YOU, WALL);

    assert_eq!(table.attackers_offered(), vec![card_id(bears)], "CR 702.3b");
}

#[test]
fn a_static_ability_can_forbid_the_attack_outright() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let other = table.board(YOU, BEARS);
    let pacifism = table.hand(YOU, PACIFISM);
    table.lands(YOU, PLAINS, 2);

    table.cast(pacifism).target(bears).resolve();

    assert_eq!(table.attackers_offered(), vec![card_id(other)], "CR 506.3c");
}

#[test]
fn vigilance_keeps_an_attacker_untapped() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let knight = table.board(YOU, KNIGHT);

    table.attack(&[(bears, THEM), (knight, THEM)]);

    assert!(table.state.object(bears).tapped, "CR 508.1f: attacking taps it");
    assert!(!table.state.object(knight).tapped, "CR 702.20b: unless it has vigilance");
}

#[test]
fn flying_is_blocked_only_by_flying_or_reach() {
    let mut table = Table::new();
    let crow = table.board(YOU, CROW);
    table.board(THEM, BEARS);
    let spider = table.board(THEM, SPIDER);
    let theirs = table.board(THEM, CROW);

    table.attack(&[(crow, THEM)]);

    let (offered, _) = table.blockers_offered(crow);
    assert_eq!(offered, vec![card_id(spider), card_id(theirs)], "CR 702.9b and 702.17b");
}

#[test]
fn menace_cannot_be_blocked_by_one_creature_alone() {
    let mut table = Table::new();
    let pack = table.board(YOU, PACK);
    let first = table.board(THEM, BEARS);
    let second = table.board(THEM, BEARS);

    table.attack(&[(pack, THEM)]);

    let (offered, min_blockers) = table.blockers_offered(pack);
    assert_eq!(offered.len(), 2);
    assert_eq!(min_blockers, 2, "CR 702.110b");
    assert!(table.refuses(&Decision::declare_blockers(&[(first, pack)])), "one is not enough");

    table
        .block(&[(first, pack), (second, pack)])
        .assign(&[(card_id(first), 2), (card_id(second), 1)])
        .through_combat();
    assert_eq!(table.state.player(THEM).life, 20, "and two of them stop it");
    assert_eq!(table.zone(pack), Some(Zone::Graveyard), "four damage back onto a 3/3");
}

#[test]
fn a_creature_may_only_block_one_attacker() {
    let mut table = Table::new();
    let first = table.board(YOU, BEARS);
    let second = table.board(YOU, BEARS);
    let blocker = table.board(THEM, WALL);

    table.attack(&[(first, THEM), (second, THEM)]).pass_until("declareBlockers");

    assert!(
        table.refuses(&Decision::declare_blockers(&[(blocker, first), (blocker, second)])),
        "CR 509.1a"
    );
}

#[test]
fn nothing_attacking_means_nobody_is_asked_to_block() {
    let mut table = Table::new();
    table.board(YOU, BEARS);
    table.board(THEM, BEARS);

    table.attack(&[]).through_combat();

    // CR 506.5: the declare blockers and combat damage steps are skipped, so the
    // one question a defender could have been asked was never asked.
    assert!(!table.saw(|it| matches!(it, engine::GameEvent::BlockersDeclared { .. })));
    assert_eq!(table.state.player(THEM).life, 20);
}
