//! CR 115.3 and 601.2c: "up to N target …" — a slot the player fills with
//! between none and N different objects.

use std::num::NonZeroU32;

use carddsl::amount::CounterKind;
use carddsl::effect::{AddCounters, Effect};
use carddsl::selector::{ObjectSelector, ObjectTarget, TargetSpec};
use engine::decision::{Decision, DecisionRequest, card_id, cast_id};
use engine::state::{ObjectId, Zone};

use crate::support::{THEM, Table, YOU, amount, selector, target, test_instant};

const BEARS: &str = "fixture:grizzly-bears";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

/// "Put a +1/+1 counter on each of up to two target creatures."
fn feed_two(table: &mut Table) -> ObjectId {
    let key = table.define(test_instant(
        "test:up-to-two",
        vec![TargetSpec::Object(ObjectTarget {
            selector: ObjectSelector {
                types: vec![carddsl::card::CardType::Creature],
                ..selector()
            },
            up_to: NonZeroU32::new(2),
        })],
        vec![Effect::AddCounters(AddCounters {
            target: target(0),
            counter: CounterKind::PlusOnePlusOne,
            amount: amount(1),
        })],
    ));
    table.hand(YOU, &key)
}

fn ids(objects: &[ObjectId]) -> Vec<String> {
    objects.iter().map(|it| card_id(*it)).collect()
}

#[test]
fn an_up_to_slot_asks_for_none_to_n_and_the_effect_happens_to_each() {
    let mut table = Table::new();
    let spell = feed_two(&mut table);
    let first = table.board(YOU, BEARS);
    let second = table.board(THEM, BEARS);

    table.cast(spell);
    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("the spell asks for its targets");
    };
    assert_eq!((request.min, request.max), (0, 2), "none, one or two");
    table.answer(&Decision::choose_targets(&ids(&[first, second]))).resolve();

    assert_eq!(table.pt(first), (3, 3));
    assert_eq!(table.pt(second), (3, 3));
}

#[test]
fn an_up_to_slot_never_stops_a_cast_and_chosen_empty_it_does_nothing() {
    let mut table = Table::new();
    let spell = feed_two(&mut table);

    // CR 601.2c: zero is a legal number of targets, so an empty board is no
    // reason the spell cannot be cast.
    assert!(table.can(&cast_id(spell)), "castable with no creature anywhere");
    table.cast(spell).resolve();

    assert!(!table.saw(|it| matches!(it, engine::GameEvent::Fizzled { .. })));
    assert_eq!(table.zone(spell), Some(Zone::Graveyard), "it resolved, doing nothing");
}

#[test]
fn the_same_object_is_not_chosen_twice_nor_more_than_n() {
    let mut table = Table::new();
    let spell = feed_two(&mut table);
    let bears = table.board(YOU, BEARS);
    let other = table.board(YOU, BEARS);
    let third = table.board(THEM, BEARS);

    table.cast(spell);
    assert!(table.refuses(&Decision::choose_targets(&ids(&[bears, bears]))), "CR 115.3");
    assert!(table.refuses(&Decision::choose_targets(&ids(&[bears, other, third]))));
    assert!(!table.refuses(&Decision::choose_targets(&[])), "none is an answer");
}

#[test]
fn one_chosen_target_left_is_enough_to_resolve() {
    let mut table = Table::new();
    table.lands(YOU, MOUNTAIN, 4);
    let feed = feed_two(&mut table);
    let strike = table.hand(YOU, STRIKE);
    let doomed = table.board(THEM, BEARS);
    let spared = table.board(THEM, BEARS);

    // The counters are aimed at both, then a Strike kills one first.
    table.cast(feed);
    table.answer(&Decision::choose_targets(&ids(&[doomed, spared])));
    table.cast(strike).target(doomed).resolve();

    assert_eq!(table.zone(doomed), Some(Zone::Graveyard));
    assert!(!table.saw(|it| matches!(it, engine::GameEvent::Fizzled { .. })), "CR 608.2b");
    assert_eq!(table.pt(spared), (3, 3), "the one still there gets its counter");
}
