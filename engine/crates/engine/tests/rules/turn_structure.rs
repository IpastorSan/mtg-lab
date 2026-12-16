//! CR 500.8 and the "first time each turn" trigger: a turn that grows a phase.

use carddsl::ability::{Ability, KeywordAbility};
use carddsl::card::CardType;
use carddsl::effect::{AdditionalCombatPhase, Effect, ForEach, Untap};
use carddsl::keyword::Keyword;
use carddsl::selector::{ObjectSelector, PlayerSelector, Ref, VarRef};
use carddsl::trigger::{ObjectEvent, TriggerEvent};
use engine::state::Step;

use crate::support::{THEM, Table, YOU, test_creature, triggered};

/// "Haste. Whenever this creature attacks for the first time each turn, untap
/// all creatures you control. After this phase, there is an additional combat
/// phase."
fn warleader(table: &mut Table) -> engine::state::ObjectId {
    let Ability::Triggered(mut trigger) = triggered(
        TriggerEvent::Attacks(ObjectEvent {
            object: ObjectSelector { this: Some(true), ..ObjectSelector::default() },
        }),
        vec![
            Effect::ForEach(ForEach {
                selector: ObjectSelector {
                    controller: Some(PlayerSelector::You),
                    types: vec![CardType::Creature],
                    ..ObjectSelector::default()
                },
                bind: "c".to_owned(),
                effects: vec![Effect::Untap(Untap {
                    target: Ref::Var(VarRef { name: "c".to_owned() }),
                })],
            }),
            Effect::AdditionalCombatPhase(AdditionalCombatPhase {}),
        ],
    ) else {
        unreachable!("triggered makes a triggered ability")
    };
    trigger.first_time_each_turn = true;
    let haste = Ability::Keyword(KeywordAbility { text: String::new(), keyword: Keyword::Haste });
    let key = table.define(test_creature(
        "test:warleader",
        3,
        4,
        vec![haste, Ability::Triggered(trigger)],
    ));
    table.board(YOU, &key)
}

#[test]
fn an_additional_combat_phase_follows_the_one_that_made_it() {
    // CR 500.8: the extra phase comes directly after this one, and a "first
    // time each turn" trigger does not make a third.
    let mut table = Table::new();
    let leader = warleader(&mut table);
    table.attack(&[(leader, THEM)]).resolve();
    assert!(!table.state.object(leader).tapped, "the trigger untapped it");

    table.attack(&[(leader, THEM)]);
    assert_eq!(table.state.turn.step, Step::DeclareAttackers, "a second combat");
    assert!(table.state.zones.stack.is_empty(), "the second attack triggers nothing");
    table.through_combat();
    assert_eq!(table.state.player(THEM).life, 14, "it hit twice");
    assert_eq!(table.state.turn.step, Step::PostcombatMain, "two combats, not three");
}

#[test]
fn a_first_time_each_turn_trigger_is_forgotten_with_the_turn() {
    let mut table = Table::new();
    let leader = warleader(&mut table);
    table.attack(&[(leader, THEM)]).resolve();
    assert_eq!(table.state.turn.triggered_once.len(), 1);
    table.next_turn();
    assert!(table.state.turn.triggered_once.is_empty(), "turn memory is about this turn");
}
