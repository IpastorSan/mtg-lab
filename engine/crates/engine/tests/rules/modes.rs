//! CR 700.2: modal spells and abilities — "choose one —".

use carddsl::ability::{Ability, Modal, Mode, SpellAbility};
use carddsl::card::{CardDef, CardType};
use carddsl::effect::{AddCounters, DealDamage, Destroy, Effect, PlayerAmount};
use carddsl::selector::{PlayerSelector, Ref};
use carddsl::trigger::{ObjectEvent, TriggerEvent};
use engine::decision::{Decision, DecisionRequest, IdsDecision};
use engine::state::Zone;

use crate::support::{
    THEM, Table, YOU, amount, selector, target, target_creature, target_object, test_card,
    test_creature, triggered,
};

const BEARS: &str = "fixture:grizzly-bears";
const BLADE: &str = "fixture:bronze-blade";

fn mode(text: &str, targets: Vec<carddsl::selector::TargetSpec>, effects: Vec<Effect>) -> Mode {
    Mode { text: text.to_owned(), targets, effects }
}

fn damage(to: Ref, value: i32) -> Effect {
    Effect::DealDamage(DealDamage { source: None, target: to, amount: amount(value) })
}

fn gain_life(value: i32) -> Effect {
    Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(value) })
}

/// Abrade: "Choose one — deal 3 damage to target creature; or destroy target
/// artifact."
fn abrade(min: u32, max: u32) -> CardDef {
    test_card(
        "test:abrade",
        "Instant",
        vec![CardType::Instant],
        vec![Ability::Spell(SpellAbility {
            text: "Choose one —".to_owned(),
            targets: Vec::new(),
            additional_costs: Vec::new(),
            effects: Vec::new(),
            modal: Some(Modal {
                min,
                max,
                modes: vec![
                    mode(
                        "Deal 3 damage to target creature.",
                        vec![target_creature()],
                        vec![damage(target(0), 3)],
                    ),
                    mode(
                        "Destroy target artifact.",
                        vec![target_object(CardType::Artifact)],
                        vec![Effect::Destroy(Destroy { target: target(0) })],
                    ),
                ],
            }),
        })],
    )
}

fn choose_modes(ids: &[&str]) -> Decision {
    Decision::ChooseMode(IdsDecision { ids: ids.iter().map(|it| (*it).to_owned()).collect() })
}

#[test]
fn a_modal_spell_asks_for_its_mode_before_its_targets() {
    let mut table = Table::new();
    let key = table.define(abrade(1, 1));
    let spell = table.hand(YOU, &key);
    let bears = table.board(THEM, BEARS);
    let blade = table.board(THEM, BLADE);

    table.cast(spell);
    let DecisionRequest::ChooseMode(request) = table.request() else {
        panic!("CR 601.2b: the modes come first, and got {:?}", table.request());
    };
    let offered: Vec<&str> = request.options.iter().map(|it| it.id.as_str()).collect();
    assert_eq!(offered, ["mode:0", "mode:1"]);
    assert_eq!((request.min, request.max), (1, 1));

    table.answer(&choose_modes(&["mode:1"]));
    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("only the chosen mode's target is asked for");
    };
    let legal: Vec<&str> = request.legal.iter().map(|it| it.id.as_str()).collect();
    assert_eq!(legal, [engine::decision::card_id(blade)], "the artifact mode targets an artifact");

    table.target(blade).resolve();
    assert_eq!(table.zone(blade), Some(Zone::Graveyard), "the chosen mode happened");
    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "and only that one");
}

#[test]
fn a_mode_with_no_legal_target_cannot_be_chosen() {
    let mut table = Table::new();
    let key = table.define(abrade(1, 1));
    let spell = table.hand(YOU, &key);
    let bears = table.board(THEM, BEARS);

    // CR 700.2a: no artifact, so "destroy target artifact" is not a mode that
    // can be chosen; with one mode left there is nothing to ask.
    table.cast(spell);
    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("one choosable mode is not a question, and got {:?}", table.request());
    };
    assert_eq!(request.legal.len(), 1);
    table.target(bears).resolve();
    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "3 damage to a 2/2");
}

#[test]
fn a_modal_spell_with_no_choosable_mode_is_not_offered() {
    let mut table = Table::new();
    let key = table.define(abrade(1, 1));
    let spell = table.hand(YOU, &key);
    assert!(!table.can(&engine::decision::cast_id(spell)), "nothing to target in either mode");
}

#[test]
fn choosing_both_modes_runs_them_in_printed_order_each_with_its_own_targets() {
    let mut table = Table::new();
    let key = table.define(abrade(1, 2));
    let spell = table.hand(YOU, &key);
    let bears = table.board(THEM, BEARS);
    let blade = table.board(THEM, BLADE);

    // Picked last-first; resolved in printed order, and the second mode's
    // `target 0` is the artifact, not the creature (CR 700.2, 601.2c).
    table.cast(spell).answer(&choose_modes(&["mode:1", "mode:0"]));
    table.target(bears).target(blade).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.zone(blade), Some(Zone::Graveyard));
}

#[test]
fn a_mode_cannot_be_chosen_twice_nor_more_modes_than_allowed() {
    let mut table = Table::new();
    let key = table.define(abrade(1, 2));
    let spell = table.hand(YOU, &key);
    table.board(THEM, BEARS);
    table.board(THEM, BLADE);

    table.cast(spell);
    assert!(table.refuses(&choose_modes(&["mode:0", "mode:0"])), "CR 700.2d");
    assert!(table.refuses(&choose_modes(&[])), "at least one");
    assert!(table.refuses(&choose_modes(&["mode:2"])), "only the modes offered");
}

#[test]
fn a_modal_trigger_chooses_its_mode_as_it_goes_on_the_stack() {
    let mut table = Table::new();
    // Apothecary Stomper: "When this creature enters, choose one — put two
    // +1/+1 counters on target creature you control; or you gain 4 life."
    let mut enters = triggered(
        TriggerEvent::EntersBattlefield(ObjectEvent {
            object: carddsl::selector::ObjectSelector { this: Some(true), ..selector() },
        }),
        Vec::new(),
    );
    if let Ability::Triggered(it) = &mut enters {
        it.modal = Some(Modal {
            min: 1,
            max: 1,
            modes: vec![
                mode(
                    "Put two +1/+1 counters on target creature you control.",
                    vec![carddsl::selector::TargetSpec::Object(carddsl::selector::ObjectTarget {
                        up_to: None,
                        selector: carddsl::selector::ObjectSelector {
                            types: vec![CardType::Creature],
                            controller: Some(PlayerSelector::You),
                            ..selector()
                        },
                    })],
                    vec![Effect::AddCounters(AddCounters {
                        target: target(0),
                        counter: carddsl::amount::CounterKind::PlusOnePlusOne,
                        amount: amount(2),
                    })],
                ),
                mode("You gain 4 life.", Vec::new(), vec![gain_life(4)]),
            ],
        });
    }
    let key = table.define(test_creature("test:stomper", 4, 4, vec![enters]));
    let stomper = table.hand(YOU, &key);
    let life = table.state.player(YOU).life;

    table.cast(stomper).pass().pass();
    let DecisionRequest::ChooseMode(request) = table.request() else {
        panic!("CR 603.3c: the trigger's mode is chosen as it is put on the stack");
    };
    assert_eq!(request.options.len(), 2, "the Stomper itself is a creature you control");

    table.answer(&choose_modes(&["mode:1"])).resolve();
    assert_eq!(table.state.player(YOU).life, life + 4);
    assert_eq!(table.pt(stomper), (4, 4), "no counters: the other mode");
}
