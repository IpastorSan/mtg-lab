//! CR 510 and the keywords that change what combat damage does.

use engine::Decision;
use engine::decision::{card_id, player_choice_id};
use engine::state::Zone;

use crate::support::{THEM, Table, YOU};

const ADDER: &str = "fixture:venom-adder";
const BEARS: &str = "fixture:grizzly-bears";
const BRUTE: &str = "fixture:rampaging-brute";
const CLERIC: &str = "fixture:blessed-cleric";
const DUELIST: &str = "fixture:twinblade-duelist";
const GIANT: &str = "fixture:hill-giant";
const GUARDIAN: &str = "fixture:stone-guardian";
const SERGEANT: &str = "fixture:sword-sergeant";
const WALL: &str = "fixture:barricade-wall";

#[test]
fn an_unblocked_attacker_hits_the_defending_player() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);

    table.attack(&[(bears, THEM)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 18, "CR 510.1a");
    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "and nothing hit it back");
}

#[test]
fn a_blocked_attacker_deals_nothing_to_the_player() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let wall = table.board(THEM, WALL);

    table.attack(&[(bears, THEM)]).block(&[(wall, bears)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 20, "CR 509.1h: a blocked creature is stopped");
    assert_eq!(table.state.object(wall).damage, 2, "the wall took it instead");
    assert_eq!(table.zone(wall), Some(Zone::Battlefield), "and a 0/4 lives through a 2/2");
}

#[test]
fn one_blocker_takes_all_of_it_without_anybody_being_asked() {
    let mut table = Table::new();
    let giant = table.board(YOU, GIANT);
    let bears = table.board(THEM, BEARS);

    table.attack(&[(giant, THEM)]).block(&[(bears, giant)]);

    // CR 510.1c: with one blocker and no trample the division is not a choice,
    // so the engine divides it and moves on.
    assert_eq!(table.request().kind(), "priority", "nobody is asked to divide it");

    table.through_combat();
    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "CR 704.5g: three onto a 2/2");
    assert_eq!(table.zone(giant), Some(Zone::Battlefield), "and a 3/3 walks away from a 2/2");
    assert_eq!(table.state.object(giant).damage, 2);
}

#[test]
fn two_blockers_share_the_damage_however_the_attacker_likes() {
    let mut table = Table::new();
    let giant = table.board(YOU, GIANT);
    let first = table.board(THEM, BEARS);
    let second = table.board(THEM, BEARS);

    table
        .attack(&[(giant, THEM)])
        .block(&[(first, giant), (second, giant)])
        .pass_until("assignCombatDamage");

    // Every point has to go somewhere (CR 510.1c), but with no damage assignment
    // order left in the 2024 rules, *where* is entirely up to the attacker: two
    // onto one bear is lethal, one onto the other is not.
    assert!(table.refuses(&Decision::assign_combat_damage(&[(card_id(first), 2)])));

    table.assign(&[(card_id(first), 2), (card_id(second), 1)]).through_combat();

    assert_eq!(table.zone(first), Some(Zone::Graveyard));
    assert_eq!(table.zone(second), Some(Zone::Battlefield));
    assert_eq!(table.state.object(second).damage, 1);
    assert_eq!(table.zone(giant), Some(Zone::Graveyard), "four damage back onto a 3/3");
}

#[test]
fn damage_is_wiped_off_at_cleanup() {
    let mut table = Table::new();
    let giant = table.board(YOU, GIANT);
    let wall = table.board(THEM, WALL);

    table.attack(&[(giant, THEM)]).block(&[(wall, giant)]).through_combat();
    assert_eq!(table.state.object(wall).damage, 3);

    table.next_turn();
    assert_eq!(table.state.object(wall).damage, 0, "CR 514.2");
}

#[test]
fn deathtouch_makes_any_amount_of_damage_lethal() {
    let mut table = Table::new();
    let giant = table.board(YOU, GIANT);
    let adder = table.board(THEM, ADDER);

    table.attack(&[(giant, THEM)]).block(&[(adder, giant)]).through_combat();

    assert_eq!(table.zone(giant), Some(Zone::Graveyard), "CR 702.2b: one point was enough");
    assert_eq!(table.zone(adder), Some(Zone::Graveyard), "and three onto a 1/1 is plenty");
}

#[test]
fn indestructible_survives_even_deathtouch() {
    let mut table = Table::new();
    let guardian = table.board(YOU, GUARDIAN);
    let adder = table.board(THEM, ADDER);

    table.attack(&[(guardian, THEM)]).block(&[(adder, guardian)]).through_combat();

    // CR 704.5h destroys, and CR 702.12b says destruction does not destroy this.
    assert_eq!(table.zone(guardian), Some(Zone::Battlefield));
    assert!(!table.state.object(guardian).deathtouch_damaged, "the flag was read and cleared");
}

#[test]
fn trample_assigns_lethal_to_the_blocker_and_the_rest_to_the_player() {
    let mut table = Table::new();
    let brute = table.board(YOU, BRUTE);
    let adder = table.board(THEM, ADDER);

    table.attack(&[(brute, THEM)]).block(&[(adder, brute)]).pass_until("assignCombatDamage");

    // CR 702.19b: the player may be assigned only what is left once every
    // blocker has lethal damage, so all four points cannot simply go through.
    let all_through = Decision::assign_combat_damage(&[(player_choice_id(THEM), 4)]);
    assert!(table.refuses(&all_through), "one point is owed to the 1/1 first");

    table.assign(&[(card_id(adder), 1), (player_choice_id(THEM), 3)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 17, "three trampled over");
    assert_eq!(table.zone(adder), Some(Zone::Graveyard));
    assert_eq!(table.zone(brute), Some(Zone::Graveyard), "and the deathtouch blocker took it with");
}

#[test]
fn first_strike_kills_before_the_regular_damage_step() {
    let mut table = Table::new();
    let sergeant = table.board(YOU, SERGEANT);
    let bears = table.board(THEM, BEARS);

    table.attack(&[(sergeant, THEM)]).block(&[(bears, sergeant)]).through_combat();

    // CR 510.4: the bears were dealt lethal damage in a step of their own and
    // were gone before they could deal any back.
    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.zone(sergeant), Some(Zone::Battlefield));
    assert_eq!(table.state.object(sergeant).damage, 0);
    // CR 510.1a: it stays blocked, so nothing reaches the player either.
    assert_eq!(table.state.player(THEM).life, 20);
}

#[test]
fn double_strike_deals_its_damage_in_both_steps() {
    let mut table = Table::new();
    let duelist = table.board(YOU, DUELIST);

    table.attack(&[(duelist, THEM)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 16, "CR 702.4b: two, and then two more");
}

#[test]
fn lifelink_gains_the_life_with_the_same_damage() {
    let mut table = Table::new();
    let cleric = table.board(YOU, CLERIC);

    table.attack(&[(cleric, THEM)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 18);
    assert_eq!(table.state.player(YOU).life, 22, "CR 702.15b");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::LifeGained { amount: 2, .. })));
}

#[test]
fn a_blocker_that_left_the_battlefield_is_out_of_combat_in_every_view() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let blocker = table.board(THEM, BEARS);
    let strike = table.hand(YOU, "fixture:lightning-strike");
    table.lands(YOU, "fixture:mountain", 2);

    table.attack(&[(bears, THEM)]).block(&[(blocker, bears)]);
    table.cast(strike).target(blocker).resolve();
    assert_eq!(table.zone(blocker), Some(Zone::Graveyard));

    // MTG-52: Immortal Phoenix died blocking and went to its owner's hand, and
    // the combat view went on naming it — by the id of a card in a hand.
    for viewer in [YOU, THEM] {
        let view = engine::view_for(&table.cards, &table.state, viewer);
        let combat = view.combat.expect("still in the declare blockers step");
        let [attack] = combat.attackers.as_slice() else { panic!("one attacker") };
        assert!(attack.blockers.is_empty(), "CR 506.4: it is out of combat");
        assert!(attack.blocked, "CR 509.1h: the attacker stays blocked");
    }

    table.through_combat();
    assert_eq!(
        table.state.player(THEM).life,
        20,
        "a blocked attacker with no blocker deals nothing"
    );
}
