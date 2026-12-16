//! CR 603: abilities that go off by themselves.

use carddsl::ability::Ability;
use carddsl::amount::{Amount, CountAmount};
use carddsl::condition::Condition;
use carddsl::effect::{DelayedTrigger, Effect, PlayerAmount, ReturnToHand};
use carddsl::selector::{ObjectSelector, ObjectTarget, PlayerSelector, Ref, TargetSpec, Zone};
use carddsl::trigger::{ObjectEvent, TriggerEvent};
use engine::decision::{Decision, DecisionRequest, IdsDecision};
use engine::events::GameEvent;
use engine::state::Zone as EngineZone;

use crate::support::{
    THEM, Table, YOU, amount, selector, target, test_creature, test_instant, triggered,
};

const BEARS: &str = "fixture:grizzly-bears";
const CHARGER: &str = "fixture:eager-charger";
const FOOTSOLDIER: &str = "fixture:doomed-footsoldier";
const FOREST: &str = "fixture:forest";
const ISLAND: &str = "fixture:island";
const MOUNTAIN: &str = "fixture:mountain";
const SCHOLAR: &str = "fixture:curious-scholar";
const SERGEANT: &str = "fixture:muster-sergeant";
const SOLDIER: &str = "token:soldier";
const STRIKE: &str = "fixture:lightning-strike";
const SWAMP: &str = "fixture:swamp";
const VAMPIRE: &str = "fixture:bloodthorn-vampire";

/// "Whenever a creature you control dies, each opponent loses 1 life."
fn dies_drain() -> TriggerEvent {
    TriggerEvent::Dies(ObjectEvent {
        object: carddsl::selector::ObjectSelector {
            controller: Some(PlayerSelector::You),
            types: vec![carddsl::card::CardType::Creature],
            ..selector()
        },
    })
}

/// The effect the drain triggers all share.
fn drain() -> Vec<Effect> {
    vec![Effect::LoseLife(PlayerAmount { player: Ref::EachOpponent, amount: amount(1) })]
}

#[test]
fn a_dies_trigger_sees_the_board_the_creature_left() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let vampire = table.board(YOU, VAMPIRE);

    table.cast(strike).target(vampire).resolve();

    assert_eq!(table.zone(vampire), Some(EngineZone::Graveyard));
    assert_eq!(
        table.state.player(THEM).life,
        19,
        "603.10: its own death is matched against the board it was still on"
    );
}

#[test]
fn a_dies_trigger_does_not_keep_firing_from_the_graveyard() {
    let mut table = Table::new();
    // The vampire is already dead; its trigger came with it and must not watch
    // from there, or the drain would go off for every creature for the rest of
    // the game.
    table.with_state(|state| {
        state.add_object(VAMPIRE.to_owned(), YOU, EngineZone::Graveyard, false);
    });
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(YOU, BEARS);

    table.cast(strike).target(bears).resolve();

    assert_eq!(table.state.player(THEM).life, 20, "the trigger is not watching any more");
}

#[test]
fn an_intervening_if_that_has_stopped_holding_does_nothing() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:sole-witness",
        1,
        1,
        vec![Ability::Triggered(carddsl::ability::TriggeredAbility {
            modal: None,
            text: String::new(),
            on: dies_drain(),
            condition: None,
            // 603.4: true when it triggers — the creature that died was still
            // there — and false again by the time it would resolve.
            intervening_if: Some(Condition::Exists(carddsl::condition::ExistsCondition {
                selector: carddsl::selector::ObjectSelector {
                    controller: Some(PlayerSelector::You),
                    types: vec![carddsl::card::CardType::Creature],
                    ..selector()
                },
            })),
            optional: false,
            first_time_each_turn: false,
            targets: Vec::new(),
            effects: drain(),
            zones: vec![Zone::Battlefield, Zone::Graveyard],
        })],
    ));
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let witness = table.board(YOU, &key);

    table.cast(strike).target(witness).resolve();

    assert_eq!(table.zone(witness), Some(EngineZone::Graveyard));
    assert_eq!(table.state.player(THEM).life, 20, "603.4: it triggered and then did nothing");
}

#[test]
fn an_intervening_if_that_still_holds_resolves() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:sole-witness",
        1,
        1,
        vec![Ability::Triggered(carddsl::ability::TriggeredAbility {
            modal: None,
            text: String::new(),
            on: dies_drain(),
            condition: None,
            intervening_if: Some(Condition::Exists(carddsl::condition::ExistsCondition {
                selector: carddsl::selector::ObjectSelector {
                    controller: Some(PlayerSelector::You),
                    types: vec![carddsl::card::CardType::Creature],
                    ..selector()
                },
            })),
            optional: false,
            first_time_each_turn: false,
            targets: Vec::new(),
            effects: drain(),
            zones: vec![Zone::Battlefield, Zone::Graveyard],
        })],
    ));
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let witness = table.board(YOU, &key);
    table.board(YOU, BEARS);

    table.cast(strike).target(witness).resolve();

    assert_eq!(table.state.player(THEM).life, 19, "the bear is still there on resolution");
}

#[test]
fn two_copies_of_one_trigger_are_not_an_order_anybody_is_asked_for() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    table.board(YOU, VAMPIRE);
    table.board(YOU, VAMPIRE);
    let bears = table.board(YOU, BEARS);

    table.cast(strike).target(bears).resolve();

    assert_eq!(
        table.state.player(THEM).life,
        18,
        "603.3b: both drained, and in either order it is the same two points"
    );
}

#[test]
fn several_distinct_triggers_go_on_the_stack_in_the_order_their_controller_chose() {
    let mut table = Table::new();
    let other = table.define(test_creature(
        "test:second-mourner",
        1,
        1,
        vec![triggered(dies_drain(), drain())],
    ));
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    table.board(YOU, VAMPIRE);
    table.board(YOU, &other);
    let bears = table.board(YOU, BEARS);

    table.cast(strike).target(bears).pass_until("orderTriggers");
    let ids: Vec<String> = match table.request() {
        DecisionRequest::OrderTriggers(request) => {
            request.triggers.iter().rev().map(|it| it.id.clone()).collect()
        }
        other => panic!("expected orderTriggers, got {}", other.kind()),
    };
    table.answer(&Decision::OrderTriggers(IdsDecision { ids })).resolve();

    assert_eq!(table.state.player(THEM).life, 18, "both of them resolved");
}

#[test]
fn one_or_more_batches_a_whole_attack_into_one_trigger() {
    let mut table = Table::new();
    let sergeant = table.board(YOU, SERGEANT);
    let first = table.board(YOU, BEARS);
    let second = table.board(YOU, BEARS);

    table.attack(&[(sergeant, THEM), (first, THEM), (second, THEM)]);
    table.resolve();

    let soldiers = table
        .state
        .zones
        .battlefield
        .iter()
        .filter(|id| table.state.object(**id).card == SOLDIER)
        .count();
    assert_eq!(soldiers, 1, "603.2f: three attackers, one trigger");
}

#[test]
fn a_delayed_trigger_goes_off_at_the_moment_it_named() {
    let mut table = Table::new();
    let key = table.define(test_instant(
        "test:promised-reward",
        Vec::new(),
        vec![Effect::DelayedTrigger(DelayedTrigger {
            when: carddsl::effect::Delay::NextEndStep,
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: amount(3),
            })],
        })],
    ));
    let spell = table.hand(YOU, &key);
    table.lands(YOU, SWAMP, 1);

    table.cast(spell).resolve();
    assert_eq!(table.state.player(YOU).life, 20, "nothing has happened yet");

    table.pass_until_step(engine::state::Step::EndStep);
    table.resolve();
    assert_eq!(table.state.player(YOU).life, 23, "603.7: it went off at the end step");
}

#[test]
fn an_enters_trigger_on_self_goes_off_for_its_own_arrival_only() {
    let mut table = Table::new();
    let scholar = table.hand(YOU, SCHOLAR);
    table.lands(YOU, ISLAND, 3);

    table.cast(scholar).resolve();
    assert_eq!(table.zone(scholar), Some(EngineZone::Battlefield));
    assert_eq!(table.state.player(YOU).hand.len(), 1, "it drew on its own arrival");

    let bears = table.hand(YOU, BEARS);
    table.lands(YOU, FOREST, 2);
    table.cast(bears).resolve();
    assert_eq!(table.state.player(YOU).hand.len(), 1, "another creature entering is not it");
}

#[test]
fn a_dies_trigger_on_self_fires_from_the_graveyard_it_went_to() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let footsoldier = table.board(YOU, FOOTSOLDIER);

    table.cast(strike).target(footsoldier).resolve();

    assert_eq!(table.zone(footsoldier), Some(EngineZone::Graveyard));
    assert_eq!(
        table.state.player(YOU).life,
        22,
        "603.10: matched against the board it was still on, resolved with it in the graveyard"
    );
}

#[test]
fn a_dies_trigger_on_self_ignores_every_other_death() {
    let mut table = Table::new();
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    table.board(YOU, FOOTSOLDIER);
    let bears = table.board(YOU, BEARS);

    table.cast(strike).target(bears).resolve();

    assert_eq!(table.state.player(YOU).life, 20, "the bears died, not the footsoldier");
}

#[test]
fn an_attacks_trigger_on_self_pumps_only_the_attacker_it_is_printed_on() {
    let mut table = Table::new();
    let charger = table.board(YOU, CHARGER);
    let bears = table.board(YOU, BEARS);

    table.attack(&[(charger, THEM), (bears, THEM)]);
    table.resolve();

    assert_eq!(table.pt(charger), (3, 2), "it attacked, so it gets +1/+0");
    assert_eq!(table.pt(bears), (2, 2), "the bears attacked beside it and get nothing");
}

#[test]
fn an_attacks_trigger_on_self_stays_quiet_when_it_stays_home() {
    let mut table = Table::new();
    let charger = table.board(YOU, CHARGER);
    let bears = table.board(YOU, BEARS);

    table.attack(&[(bears, THEM)]);
    table.resolve();

    assert_eq!(table.pt(charger), (2, 2));
}

#[test]
fn self_in_an_effect_selector_is_the_source_and_nothing_else() {
    let mut table = Table::new();
    // "When this creature enters, you gain 1 life for each creature that is
    // this creature": a count that is 1 however crowded the board is.
    let key = table.define(test_creature(
        "test:lone-counter",
        1,
        1,
        vec![triggered(
            TriggerEvent::EntersBattlefield(ObjectEvent {
                object: ObjectSelector { this: Some(true), ..selector() },
            }),
            vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: Amount::Count(CountAmount {
                    of: ObjectSelector {
                        types: vec![carddsl::card::CardType::Creature],
                        this: Some(true),
                        ..selector()
                    },
                }),
            })],
        )],
    ));
    table.board(YOU, BEARS);
    table.board(THEM, BEARS);
    let counter = table.hand(YOU, &key);

    table.cast(counter).resolve();

    assert_eq!(table.state.player(YOU).life, 21, "three creatures, one of them itself");
}

/// "When this creature enters, return target creature an opponent controls to
/// its owner's hand" — Exclusion Mage, the card that found the bug.
fn bounce_on_arrival(table: &mut Table) -> String {
    let Ability::Triggered(arrival) = triggered(
        TriggerEvent::EntersBattlefield(ObjectEvent {
            object: ObjectSelector { this: Some(true), ..selector() },
        }),
        vec![Effect::ReturnToHand(ReturnToHand { target: target(0) })],
    ) else {
        unreachable!("`triggered` writes a triggered ability")
    };
    let theirs = ObjectSelector {
        types: vec![carddsl::card::CardType::Creature],
        controller: Some(PlayerSelector::Opponent),
        ..selector()
    };
    table.define(test_creature(
        "test:exclusion",
        2,
        2,
        vec![Ability::Triggered(carddsl::ability::TriggeredAbility {
            modal: None,
            targets: vec![TargetSpec::Object(ObjectTarget { selector: theirs, up_to: None })],
            ..arrival
        })],
    ))
}

#[test]
fn a_trigger_with_nothing_to_target_is_removed_rather_than_asked_about() {
    let mut table = Table::new();
    let key = bounce_on_arrival(&mut table);
    table.board(YOU, BEARS);
    let mage = table.hand(YOU, &key);

    table.cast(mage).resolve();

    // CR 603.3d: no opponent's creature, so no `chooseTargets` with an empty
    // list — a question nobody could answer — and nothing left on the stack.
    assert_eq!(table.zone(mage), Some(EngineZone::Battlefield));
    assert!(table.state.zones.stack.is_empty());
    assert!(matches!(table.request(), DecisionRequest::Priority(_)));
    assert!(!table.saw(|it| matches!(it, GameEvent::AbilityTriggered { .. })));
}

#[test]
fn a_trigger_with_something_to_target_still_asks() {
    let mut table = Table::new();
    let key = bounce_on_arrival(&mut table);
    let theirs = table.board(THEM, BEARS);
    let mage = table.hand(YOU, &key);

    table.cast(mage).pass().pass();

    assert!(matches!(table.request(), DecisionRequest::ChooseTargets(_)));
    table.target(theirs).resolve();
    assert_eq!(table.zone(theirs), Some(EngineZone::Hand));
}

#[test]
fn a_reflexive_trigger_chooses_its_own_targets_after_the_spell() {
    // CR 603.12: "You gain 1 life. When you do, tap target creature an opponent
    // controls." The spell has no targets; the trigger has one.
    let mut table = Table::new();
    let card = crate::support::test_instant(
        "test:trick",
        Vec::new(),
        vec![
            carddsl::effect::Effect::GainLife(carddsl::effect::PlayerAmount {
                player: carddsl::selector::Ref::Controller,
                amount: crate::support::amount(1),
            }),
            carddsl::effect::Effect::ReflexiveTrigger(carddsl::effect::ReflexiveTrigger {
                targets: vec![crate::support::target_creature()],
                effects: vec![carddsl::effect::Effect::Tap(carddsl::effect::Tap {
                    target: crate::support::target(0),
                })],
            }),
        ],
    );
    let key = table.define(card);
    let trick = table.hand(crate::support::YOU, &key);
    let bears = table.board(crate::support::THEM, "fixture:grizzly-bears");

    table.cast(trick);
    while !matches!(table.request(), engine::decision::DecisionRequest::ChooseTargets(_)) {
        table.pass();
    }
    assert_eq!(table.state.player(crate::support::YOU).life, 21, "the spell resolved first");
    table.target(bears).resolve();
    assert!(table.state.object(bears).tapped);
    assert_eq!(
        table.state.player(crate::support::YOU).graveyard.len(),
        1,
        "only the spell: the trigger ceased to exist rather than becoming a card"
    );
}

#[test]
fn a_granted_dies_trigger_fires_and_reads_its_own_creature() {
    // "Until end of turn, target creature gains 'When this creature dies,
    // return it to the battlefield tapped under its owner's control.'"
    use carddsl::ability::{Ability, TriggeredAbility};
    use carddsl::effect::{Destroy, Effect, GrantAbility, PutOntoBattlefield};
    use carddsl::selector::{ObjectSelector, Ref, TriggeredRef};
    use carddsl::trigger::{ObjectEvent, TriggerEvent};
    use engine::state::Zone as EngineZone;
    let mut table = Table::new();
    let dies = Ability::Triggered(TriggeredAbility {
        modal: None,
        text: "When this creature dies, return it to the battlefield tapped.".to_owned(),
        on: TriggerEvent::Dies(ObjectEvent {
            object: ObjectSelector { this: Some(true), ..ObjectSelector::default() },
        }),
        condition: None,
        intervening_if: None,
        optional: false,
        first_time_each_turn: false,
        targets: Vec::new(),
        effects: vec![Effect::PutOntoBattlefield(PutOntoBattlefield {
            target: Ref::Triggered(TriggeredRef { var: "object".to_owned() }),
            controller: None,
            tapped: true,
            counters: Some(carddsl::effect::EntryCounters {
                counter: carddsl::amount::CounterKind::PlusOnePlusOne,
                amount: crate::support::amount(1),
            }),
        })],
        zones: vec![carddsl::selector::Zone::Battlefield, carddsl::selector::Zone::Graveyard],
    });
    let malice = crate::support::test_instant(
        "test:malice",
        vec![crate::support::target_creature()],
        vec![Effect::GrantAbility(GrantAbility {
            target: crate::support::target(0),
            ability: Box::new(dies),
            duration: carddsl::duration::Duration::EndOfTurn,
        })],
    );
    let malice = table.define(malice);
    let malice = table.hand(crate::support::YOU, &malice);
    let kill = crate::support::test_instant(
        "test:kill",
        vec![crate::support::target_creature()],
        vec![Effect::Destroy(Destroy { target: crate::support::target(0) })],
    );
    let kill = table.define(kill);
    let kill = table.hand(crate::support::YOU, &kill);
    let bears = table.board(crate::support::YOU, "fixture:grizzly-bears");

    table.cast(malice).target(bears).resolve();
    table.cast(kill).target(bears).resolve();
    assert_eq!(table.zone(bears), Some(EngineZone::Battlefield), "it came back");
    assert!(table.state.object(bears).tapped);
    assert_eq!(table.pt(bears), (3, 3), "with a +1/+1 counter on it");
    assert_eq!(table.pt(bears), (3, 3), "with a +1/+1 counter on it");
}
