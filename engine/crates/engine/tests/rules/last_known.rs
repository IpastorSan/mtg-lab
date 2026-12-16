//! CR 608.2h: an object that has left the battlefield is read as it last
//! existed there — "its power" after it was sacrificed, or as it died.

use carddsl::ability::{Ability, ActivatedAbility};
use carddsl::amount::{Amount, CounterKind, PowerOfAmount};
use carddsl::cost::{Cost, SacrificeCost};
use carddsl::effect::{DealDamage, Effect, PlayerAmount};
use carddsl::selector::{ObjectSelector, Ref};
use carddsl::trigger::{ObjectEvent, TriggerEvent};
use engine::decision::activate_id;

use crate::support::{THEM, Table, YOU, target, target_creature, test_creature, triggered};

fn power_of_self() -> Amount {
    Amount::PowerOf(PowerOfAmount { object: Ref::This })
}

#[test]
fn a_creature_sacrificed_as_a_cost_deals_its_last_known_power() {
    // "Sacrifice this creature: It deals damage equal to its power to target
    // creature."
    let mut table = Table::new();
    let card = test_creature(
        "test:immolator",
        2,
        2,
        vec![Ability::Activated(ActivatedAbility {
            text: "Sacrifice this creature: It deals damage equal to its power to target creature."
                .to_owned(),
            costs: vec![Cost::Sacrifice(SacrificeCost { what: Some(Ref::This), selector: None })],
            targets: vec![target_creature()],
            effects: vec![Effect::DealDamage(DealDamage {
                source: None,
                target: target(0),
                amount: power_of_self(),
            })],
            modal: None,
            is_mana_ability: false,
            limit: None,
            zones: Vec::new(),
        })],
    );
    let key = table.define(card);
    let immolator = table.board(YOU, &key);
    table.with_state(|state| {
        state
            .object_mut(immolator)
            .counters
            .push(engine::state::CounterStack { kind: CounterKind::PlusOnePlusOne, count: 2 });
    });
    let giant = table.board(THEM, "fixture:hill-giant");

    table.act(&activate_id(immolator, 0)).target(giant).resolve();
    assert_eq!(
        table.zone(giant),
        Some(engine::state::Zone::Graveyard),
        "four damage, not the printed two"
    );
}

#[test]
fn a_dies_trigger_reads_the_power_it_died_with() {
    // "When this creature dies, you gain life equal to its power."
    let mut table = Table::new();
    let card = test_creature(
        "test:panda",
        1,
        1,
        vec![triggered(
            TriggerEvent::Dies(ObjectEvent {
                object: ObjectSelector { this: Some(true), ..ObjectSelector::default() },
            }),
            vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: power_of_self(),
            })],
        )],
    );
    let key = table.define(card);
    let panda = table.board(YOU, &key);
    table.with_state(|state| {
        state
            .object_mut(panda)
            .counters
            .push(engine::state::CounterStack { kind: CounterKind::PlusOnePlusOne, count: 2 });
        state.object_mut(panda).damage = 3;
    });
    table.resolve();
    assert_eq!(table.state.player(YOU).life, 23, "it died a 3/3");
}
