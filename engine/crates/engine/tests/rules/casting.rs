//! CR 601: casting a spell, and when you are allowed to.

use engine::decision::{ActionKind, DecisionRequest, Timing, cast_id};
use engine::state::Zone;

use crate::support::{THEM, Table, YOU};

const BEARS: &str = "fixture:grizzly-bears";
const FOREST: &str = "fixture:forest";
const GROWTH: &str = "fixture:giant-growth";
const PACIFISM: &str = "fixture:pacifism";
const PLAINS: &str = "fixture:plains";

#[test]
fn a_spell_you_cannot_pay_for_is_not_offered() {
    let mut table = Table::new();
    let bears = table.hand(YOU, BEARS);
    table.lands(YOU, FOREST, 1);
    assert!(!table.can(&cast_id(bears)), "{{1}}{{G}} is not one Forest");

    table.lands(YOU, FOREST, 1);
    assert!(table.can(&cast_id(bears)), "two Forests are");
}

#[test]
fn casting_a_creature_taps_for_it_and_puts_it_on_the_stack() {
    let mut table = Table::new();
    let bears = table.hand(YOU, BEARS);
    table.lands(YOU, FOREST, 2);

    table.cast(bears);

    assert_eq!(table.zone(bears), Some(Zone::Stack), "CR 601.2a: the card is the spell");
    assert_eq!(table.state.zones.stack.len(), 1);
    assert_eq!(
        table.state.zones.battlefield.iter().filter(|it| table.state.object(**it).tapped).count(),
        2,
        "both Forests paid for it"
    );
    assert!(table.saw(|it| matches!(it, engine::GameEvent::SpellCast { .. })));
    // CR 117.3c: the caster keeps priority and may respond to their own spell.
    assert_eq!(table.state.turn.priority, Some(YOU));

    table.resolve();
    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "CR 608.3");
}

#[test]
fn a_sorcery_speed_spell_waits_for_an_empty_stack() {
    let mut table = Table::new();
    let bears = table.hand(YOU, BEARS);
    let growth = table.hand(YOU, GROWTH);
    table.lands(YOU, FOREST, 4);
    let theirs = table.board(THEM, BEARS);

    let creature = table.options().iter().find(|it| it.id == cast_id(bears)).cloned();
    let instant = table.options().iter().find(|it| it.id == cast_id(growth)).cloned();
    assert_eq!(creature.expect("a creature to cast").timing, Timing::Sorcery);
    assert_eq!(instant.expect("an instant to cast").timing, Timing::Instant);

    // With something already on the stack, only the instant is still legal
    // (CR 307.1): the creature has to wait for the stack to empty.
    table.cast(growth);
    table.target(theirs);
    assert!(!table.can(&cast_id(bears)), "a creature is a sorcery-speed action");
}

#[test]
fn a_spell_asks_for_its_targets_before_it_is_paid_for() {
    let mut table = Table::new();
    let growth = table.hand(YOU, GROWTH);
    table.lands(YOU, FOREST, 1);
    let mine = table.board(YOU, BEARS);
    let theirs = table.board(THEM, BEARS);

    table.cast(growth);

    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("a targeted spell asks for its target");
    };
    assert_eq!(request.player, YOU);
    assert_eq!(request.min, 1);
    assert_eq!(request.max, 1);
    let legal: Vec<&str> = request.legal.iter().map(|it| it.id.as_str()).collect();
    assert_eq!(
        legal,
        [engine::decision::card_id(mine), engine::decision::card_id(theirs)],
        "either creature is a legal target"
    );
    // The lands are untapped until the target is chosen (CR 601.2c before .2h).
    assert!(table.state.zones.battlefield.iter().all(|it| !table.state.object(*it).tapped));

    table.target(theirs).resolve();
    assert_eq!(table.pt(theirs), (5, 5));
    assert_eq!(table.pt(mine), (2, 2), "only the target grew");
}

#[test]
fn a_hexproof_creature_is_not_a_target_an_opponent_may_choose() {
    let mut table = Table::new();
    let growth = table.hand(YOU, GROWTH);
    table.lands(YOU, FOREST, 1);
    let mine = table.board(YOU, "fixture:hexproof-sentinel");
    let theirs = table.board(THEM, "fixture:hexproof-sentinel");

    table.cast(growth);

    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("a targeted spell asks for its target");
    };
    let legal: Vec<&str> = request.legal.iter().map(|it| it.id.as_str()).collect();
    assert_eq!(legal, [engine::decision::card_id(mine)], "CR 702.11b: yours is still yours");
    assert!(!legal.contains(&engine::decision::card_id(theirs).as_str()));
}

#[test]
fn an_aura_attaches_to_the_creature_its_spell_targeted() {
    let mut table = Table::new();
    let pacifism = table.hand(YOU, PACIFISM);
    table.lands(YOU, PLAINS, 2);
    let bears = table.board(THEM, BEARS);

    // CR 303.4a: an Aura spell's target is what its Enchant keyword describes,
    // even though nothing is printed in its `targets`.
    let option = table.options().iter().find(|it| it.id == cast_id(pacifism)).cloned();
    let option = option.expect("Pacifism can be cast");
    assert_eq!(option.kind, ActionKind::Cast);
    assert!(option.needs_targets, "Enchant creature is a target");

    table.cast(pacifism).target(bears).resolve();

    assert_eq!(table.zone(pacifism), Some(Zone::Battlefield));
    assert_eq!(
        table.state.object(pacifism).attached_to.map(|it| it.id),
        Some(bears),
        "it enchants what it targeted"
    );
    assert_eq!(
        table.state.object(bears).attachments.iter().map(|it| it.id).collect::<Vec<_>>(),
        [pacifism],
        "and the creature knows about it"
    );
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Attached { .. })));
}
