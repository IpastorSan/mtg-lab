//! CR 120.3: damage is dealt by a source, and what the source is decides
//! what the damage does — even when the source is not the spell.

use carddsl::amount::{Amount, PowerOfAmount, ToughnessOfAmount};
use carddsl::effect::{DealDamage, Destroy, Effect, PlayerAmount};
use carddsl::selector::Ref;
use engine::state::{ObjectId, Zone};

use crate::support::{THEM, Table, YOU, target, target_creature, test_instant};

const BEARS: &str = "fixture:grizzly-bears";
const CLERIC: &str = "fixture:blessed-cleric";
const ADDER: &str = "fixture:venom-adder";
const GIANT: &str = "fixture:hill-giant";

/// "Target creature deals damage equal to its power to target creature": the
/// shape of a one-sided fight such as Felling Blow's.
fn bite(table: &mut Table) -> ObjectId {
    let key = table.define(test_instant(
        "test:bite",
        vec![target_creature(), target_creature()],
        vec![Effect::DealDamage(DealDamage {
            source: Some(target(0)),
            target: target(1),
            amount: Amount::PowerOf(PowerOfAmount { object: target(0) }),
        })],
    ));
    table.hand(YOU, &key)
}

#[test]
fn the_named_creature_deals_the_damage_and_takes_none_back() {
    let mut table = Table::new();
    let spell = bite(&mut table);
    let giant = table.board(YOU, GIANT);
    let bears = table.board(THEM, BEARS);

    table.cast(spell).target(giant).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "three damage from a 3/3");
    assert_eq!(table.zone(giant), Some(Zone::Battlefield));
    assert!(table.state.object(giant).damage == 0, "one-sided: not a fight (CR 701.13)");
}

#[test]
fn the_sources_lifelink_and_deathtouch_come_with_its_damage() {
    let mut table = Table::new();
    let first = bite(&mut table);
    let second = bite(&mut table);
    let cleric = table.board(YOU, CLERIC);
    let adder = table.board(YOU, ADDER);
    let bears = table.board(THEM, BEARS);
    let giant = table.board(THEM, GIANT);

    // CR 702.15b: the cleric's controller gains what the cleric dealt.
    table.cast(first).target(cleric).target(bears).resolve();
    assert_eq!(table.state.player(YOU).life, 22);
    // CR 702.2b: one damage from a deathtouch source is lethal.
    table.cast(second).target(adder).target(giant).resolve();
    assert_eq!(table.zone(giant), Some(Zone::Graveyard));
}

#[test]
fn a_source_that_has_left_deals_nothing() {
    let mut table = Table::new();
    let spell = bite(&mut table);
    let giant = table.board(YOU, GIANT);
    let bears = table.board(THEM, BEARS);

    let kill = table.define(test_instant(
        "test:kill",
        vec![target_creature()],
        vec![Effect::Destroy(Destroy { target: target(0) })],
    ));
    let kill = table.hand(YOU, &kill);

    // The kill goes on top and resolves first, taking the bite's source away.
    table.cast(spell).target(giant).target(bears);
    table.cast(kill).target(giant).resolve();

    assert_eq!(table.zone(giant), Some(Zone::Graveyard));
    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "the bite still resolved, harmlessly");
}

#[test]
fn toughness_of_a_creature_just_destroyed_is_still_read() {
    let mut table = Table::new();
    // "Destroy target creature. You gain life equal to its toughness."
    let key = table.define(test_instant(
        "test:feast",
        vec![target_creature()],
        vec![
            Effect::Destroy(Destroy { target: target(0) }),
            Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: Amount::ToughnessOf(ToughnessOfAmount { object: target(0) }),
            }),
        ],
    ));
    let spell = table.hand(YOU, &key);
    let giant = table.board(THEM, GIANT);

    table.cast(spell).target(giant).resolve();

    assert_eq!(table.zone(giant), Some(Zone::Graveyard));
    assert_eq!(table.state.player(YOU).life, 23, "CR 608.2h: the 3/3's toughness");
}
