//! CR 704: the rules nobody has to remember to apply.

use engine::state::{GameEndReason, GameResult, LossReason, Zone};

use crate::support::{THEM, Table, YOU};

const BEARS: &str = "fixture:grizzly-bears";
const CHAMPION: &str = "fixture:lone-champion";
const DISFIGURE: &str = "fixture:disfigure";
const DRUID: &str = "fixture:nurturing-druid";
const FOREST: &str = "fixture:forest";
const GUARDIAN: &str = "fixture:stone-guardian";
const MOUNTAIN: &str = "fixture:mountain";
const PACIFISM: &str = "fixture:pacifism";
const PLAINS: &str = "fixture:plains";
const SOLDIER: &str = "token:soldier";
const STRIKE: &str = "fixture:lightning-strike";
const SWAMP: &str = "fixture:swamp";
const TOUCH: &str = "fixture:withering-touch";

#[test]
fn lethal_damage_destroys_a_creature() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(THEM, BEARS);

    table.cast(strike).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "704.5g: three damage on a 2/2");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Destroyed { .. })));
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Died { .. })));
}

#[test]
fn indestructible_shrugs_off_lethal_damage_but_not_zero_toughness() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    let disfigure = table.hand(YOU, DISFIGURE);
    table.lands(YOU, MOUNTAIN, 2);
    table.lands(YOU, SWAMP, 1);
    let guardian = table.board(THEM, GUARDIAN);

    table.cast(strike).target(guardian).resolve();
    assert_eq!(table.zone(guardian), Some(Zone::Battlefield), "702.12b: it is not destroyed");
    assert_eq!(table.state.object(guardian).damage, 3, "the damage is still marked on it");

    // 704.5f is not destruction, so indestructible does not save it.
    table.cast(disfigure).target(guardian).resolve();
    assert_eq!(table.zone(guardian), Some(Zone::Graveyard), "704.5f: no toughness left");
    assert!(!table.saw(|it| matches!(it, engine::GameEvent::Destroyed { .. })));
}

#[test]
fn an_aura_enchanting_nothing_goes_to_the_graveyard() {
    let mut table = Table::new();
    let pacifism = table.hand(YOU, PACIFISM);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(THEM, BEARS);

    table.cast(pacifism).target(bears).resolve();
    assert_eq!(table.zone(pacifism), Some(Zone::Battlefield));

    table.cast(strike).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.zone(pacifism), Some(Zone::Graveyard), "704.5m: nothing left to enchant");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Unattached { .. })));
}

#[test]
fn the_legend_rule_keeps_the_one_that_arrived_last() {
    let mut table = Table::new();
    let first = table.board(YOU, CHAMPION);
    let second = table.board(YOU, CHAMPION);
    let theirs = table.board(THEM, CHAMPION);

    // Asking for the options is enough: state-based actions run before anybody
    // is offered anything (CR 704.3).
    table.pass();

    assert_eq!(table.zone(first), Some(Zone::Graveyard), "704.5j");
    assert_eq!(table.zone(second), Some(Zone::Battlefield), "v0 keeps the newest, without asking");
    assert_eq!(table.zone(theirs), Some(Zone::Battlefield), "the rule is per controller");
}

#[test]
fn a_token_that_leaves_the_battlefield_stops_existing() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let soldier = table.token(THEM, SOLDIER);

    table.cast(strike).target(soldier).resolve();

    assert_eq!(table.zone(soldier), None, "704.5e: it is in no zone at all");
    assert!(table.state.player(THEM).graveyard.is_empty(), "not even in the graveyard");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::CeasedToExist { .. })));
}

#[test]
fn a_player_at_zero_life_loses_and_the_other_one_wins() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    table.state.player_mut(THEM).life = 3;

    table.cast(strike).target_player(THEM).resolve();

    assert!(table.state.player(THEM).has_lost);
    assert_eq!(table.state.player(THEM).loss_reason, Some(LossReason::LifeTotal), "704.5a");
    assert_eq!(
        table.state.result,
        Some(GameResult::Winner { player: YOU, reason: GameEndReason::OpponentLost })
    );
}

#[test]
fn everybody_losing_at_once_is_a_draw() {
    let mut table = Table::new();
    table.state.player_mut(YOU).life = 0;
    table.state.player_mut(THEM).life = 0;

    table.pass();

    assert_eq!(
        table.state.result,
        Some(GameResult::Draw { reason: GameEndReason::SimultaneousLoss }),
        "CR 104.4b"
    );
}

#[test]
fn drawing_from_an_empty_library_is_a_loss_the_next_time_anybody_looks() {
    let mut table = Table::new();
    table.state.player_mut(THEM).drew_from_empty_library = true;

    assert!(!table.state.player(THEM).has_lost, "the flag alone is not a loss");
    table.pass();

    assert_eq!(table.state.player(THEM).loss_reason, Some(LossReason::EmptyLibrary), "704.5b");
    assert_eq!(
        table.state.result,
        Some(GameResult::Winner { player: YOU, reason: GameEndReason::OpponentLost })
    );
}

#[test]
fn a_plus_one_counter_and_a_minus_one_counter_cancel_out() {
    use carddsl::amount::CounterKind;

    let mut table = Table::new();
    let druid = table.board(YOU, DRUID);
    let bears = table.board(YOU, BEARS);
    let touch = table.hand(YOU, TOUCH);
    table.lands(YOU, FOREST, 2);
    table.lands(YOU, SWAMP, 1);

    table.act(&engine::decision::activate_id(druid, 0)).target(bears).resolve();
    assert_eq!(table.pt(bears), (3, 3), "one +1/+1 counter");

    table.cast(touch).target(bears).resolve();

    assert_eq!(table.state.object(bears).counters(CounterKind::PlusOnePlusOne), 0);
    assert_eq!(table.state.object(bears).counters(CounterKind::MinusOneMinusOne), 0);
    assert_eq!(table.pt(bears), (2, 2), "704.5q: as many of each as it can, which is one");
}
