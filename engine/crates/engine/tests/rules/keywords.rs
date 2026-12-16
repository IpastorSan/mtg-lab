//! CR 702: the keywords the engine owns, and the two it writes out as abilities.

use engine::decision::{Decision, DecisionRequest, YesNoDecision};
use engine::state::Zone;

use crate::support::{THEM, Table, YOU};

const ADEPT: &str = "fixture:kindled-adept";
const BEARS: &str = "fixture:grizzly-bears";
const BLADE: &str = "fixture:bronze-blade";
const BLAST: &str = "fixture:searing-blast";
const FOREST: &str = "fixture:forest";
const MOUNTAIN: &str = "fixture:mountain";
const ORACLE: &str = "fixture:warded-oracle";
const STRIKE: &str = "fixture:lightning-strike";

/// The id of the equip ability: one past the card's two printed abilities.
const EQUIP: usize = 2;

#[test]
fn equip_attaches_the_equipment_and_the_bonus_follows_it() {
    let mut table = Table::new();
    let blade = table.board(YOU, BLADE);
    let bears = table.board(YOU, BEARS);
    table.lands(YOU, FOREST, 2);

    assert_eq!(table.pt(bears), (2, 2), "nothing is attached yet");
    table.act(&engine::decision::activate_id(blade, EQUIP)).target(bears).resolve();

    assert_eq!(table.pt(bears), (4, 2), "702.6: the equipped creature gets +2/+0");
    assert_eq!(
        table.state.object(blade).attached_to.map(|it| it.id),
        Some(bears),
        "and the two references agree"
    );
}

#[test]
fn equip_is_a_sorcery_speed_action() {
    let mut table = Table::new();
    let blade = table.board(YOU, BLADE);
    table.board(YOU, BEARS);
    table.lands(YOU, FOREST, 2);
    let equip = engine::decision::activate_id(blade, EQUIP);

    assert!(table.can(&equip), "702.6b: a main phase with an empty stack is when");
    table.pass_until("declareAttackers");
    table.answer(&Decision::declare_attackers(&[]));
    table.pass_until("priority");

    assert!(!table.can(&equip), "and combat is not");
}

#[test]
fn an_equipment_whose_creature_dies_stays_on_the_battlefield() {
    let mut table = Table::new();
    let blade = table.board(YOU, BLADE);
    let bears = table.board(YOU, BEARS);
    table.lands(YOU, FOREST, 2);
    table.lands(YOU, MOUNTAIN, 2);
    let strike = table.hand(YOU, STRIKE);

    table.act(&engine::decision::activate_id(blade, EQUIP)).target(bears).resolve();
    table.cast(strike).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.zone(blade), Some(Zone::Battlefield), "301.5: an Equipment is not an Aura");
    assert_eq!(table.state.object(blade).attached_to, None, "it just came off");
}

#[test]
fn ward_counters_a_spell_whose_controller_will_not_pay() {
    let mut table = Table::new();
    let oracle = table.board(THEM, ORACLE);
    let strike = table.hand(YOU, STRIKE);
    // Four: two for the spell, and two more so that declining the tax is a
    // decision rather than an inability.
    table.lands(YOU, MOUNTAIN, 4);

    table.cast(strike).target(oracle).pass_until("yesNo");
    table.answer(&Decision::YesNo(YesNoDecision { yes: false })).resolve();

    assert_eq!(table.zone(oracle), Some(Zone::Battlefield), "702.21: it was never dealt damage");
    assert!(table.saw(|it| matches!(it, engine::GameEvent::Countered { .. })));
}

#[test]
fn ward_lets_a_spell_through_when_the_tax_is_paid() {
    let mut table = Table::new();
    let oracle = table.board(THEM, ORACLE);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 4);

    table.cast(strike).target(oracle).pass_until("yesNo");
    table.answer(&Decision::YesNo(YesNoDecision { yes: true })).resolve();

    assert_eq!(table.zone(oracle), Some(Zone::Graveyard), "a 2/3 does not survive three damage");
}

#[test]
fn ward_does_not_trigger_on_its_own_controller() {
    let mut table = Table::new();
    let oracle = table.board(YOU, ORACLE);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);

    table.cast(strike).target(oracle).resolve();

    assert_eq!(table.zone(oracle), Some(Zone::Graveyard), "702.21a: ward taxes opponents only");
}

#[test]
fn a_prowess_shaped_trigger_pumps_on_a_noncreature_spell() {
    let mut table = Table::new();
    let adept = table.board(YOU, ADEPT);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(THEM, BEARS);

    assert_eq!(table.pt(adept), (1, 2));
    table.cast(strike).target(bears).resolve();

    assert_eq!(table.pt(adept), (2, 3), "702.108: an instant is a noncreature spell");
}

#[test]
fn a_prowess_shaped_trigger_ignores_a_creature_spell() {
    let mut table = Table::new();
    let adept = table.board(YOU, ADEPT);
    let bears = table.hand(YOU, BEARS);
    table.lands(YOU, FOREST, 2);

    table.cast(bears).resolve();

    assert_eq!(table.pt(adept), (1, 2), "the type filter is what makes it prowess");
}

#[test]
fn a_kicker_is_offered_when_it_can_be_paid_and_changes_what_the_spell_does() {
    let mut table = Table::new();
    let blast = table.hand(YOU, BLAST);
    table.lands(YOU, MOUNTAIN, 3);

    table.cast(blast);
    let DecisionRequest::PayAdditional(request) = table.request() else {
        panic!("702.33: three lands can pay {{R}} and the kicker's {{2}}");
    };
    let kicker = request.options[0].id.clone();
    table
        .answer(&Decision::PayAdditional(engine::decision::IdsDecision { ids: vec![kicker] }))
        .target_player(THEM)
        .resolve();

    assert_eq!(table.state.player(THEM).life, 16, "kicked, it deals four");
}

#[test]
fn a_kicker_nobody_can_afford_is_not_offered() {
    let mut table = Table::new();
    let blast = table.hand(YOU, BLAST);
    table.lands(YOU, MOUNTAIN, 1);

    table.cast(blast).target_player(THEM).resolve();

    assert_eq!(table.state.player(THEM).life, 18, "unkicked, it deals two");
}

#[test]
fn prowess_pumps_for_a_noncreature_spell_until_end_of_turn() {
    // CR 702.108a.
    let mut table = Table::new();
    let monk = crate::support::test_creature(
        "test:monk",
        1,
        1,
        vec![carddsl::ability::Ability::Keyword(carddsl::ability::KeywordAbility {
            text: "Prowess".to_owned(),
            keyword: carddsl::keyword::Keyword::Prowess,
        })],
    );
    let monk = table.define(monk);
    let monk = table.board(crate::support::YOU, &monk);
    let gift = crate::support::test_instant(
        "test:gift",
        Vec::new(),
        vec![carddsl::effect::Effect::GainLife(carddsl::effect::PlayerAmount {
            player: carddsl::selector::Ref::Controller,
            amount: crate::support::amount(1),
        })],
    );
    let gift = table.define(gift);
    let gift = table.hand(crate::support::YOU, &gift);
    let bear = table.hand(crate::support::YOU, "fixture:grizzly-bears");
    table.lands(crate::support::YOU, "fixture:forest", 2);

    table.cast(gift).resolve();
    assert_eq!(table.pt(monk), (2, 2));
    table.cast(bear).resolve();
    assert_eq!(table.pt(monk), (2, 2), "a creature spell is not one");
    table.next_turn();
    assert_eq!(table.pt(monk), (1, 1));
}

#[test]
fn hexproof_from_instants_stops_only_an_opponents_instants() {
    // CR 702.11d.
    use carddsl::card::CardType;
    use carddsl::selector::ObjectSelector;
    let mut table = Table::new();
    let saint = crate::support::test_creature(
        "test:saint",
        2,
        2,
        vec![carddsl::ability::Ability::Keyword(carddsl::ability::KeywordAbility {
            text: "hexproof from instants".to_owned(),
            keyword: carddsl::keyword::Keyword::HexproofFrom(carddsl::keyword::HexproofFrom {
                selector: ObjectSelector {
                    types: vec![CardType::Instant],
                    ..ObjectSelector::default()
                },
            }),
        })],
    );
    let saint = table.define(saint);
    let theirs = table.board(crate::support::THEM, &saint);
    let shove = |key: &str, types: Vec<CardType>| {
        let mut card = crate::support::test_instant(
            key,
            vec![crate::support::target_creature()],
            vec![carddsl::effect::Effect::Tap(carddsl::effect::Tap {
                target: crate::support::target(0),
            })],
        );
        card.printed.types = types;
        card
    };
    let instant = table.define(shove("test:instant-tap", vec![CardType::Instant]));
    let instant = table.hand(crate::support::YOU, &instant);
    let sorcery = table.define(shove("test:sorcery-tap", vec![CardType::Sorcery]));
    let sorcery = table.hand(crate::support::YOU, &sorcery);

    assert!(!table.can(&engine::decision::cast_id(instant)), "no legal target");
    table.cast(sorcery).target(theirs).resolve();
    assert!(table.state.object(theirs).tapped);
}

/// A {G} 2/2 with kicker {2}: "When this creature enters, if it was kicked, you
/// gain 3 life."
fn healer(table: &mut Table) -> engine::state::ObjectId {
    use carddsl::ability::{Ability, KeywordAbility, TriggeredAbility};
    let mut card = crate::support::test_creature(
        "test:healer",
        2,
        2,
        vec![
            Ability::Keyword(KeywordAbility {
                text: "Kicker {2}".to_owned(),
                keyword: carddsl::keyword::Keyword::Kicker(carddsl::keyword::Kicker {
                    cost: vec![carddsl::cost::Cost::Mana(carddsl::cost::ManaCost {
                        mana: "{2}".to_owned(),
                    })],
                }),
            }),
            Ability::Triggered(TriggeredAbility {
                modal: None,
                text: "When this creature enters, if it was kicked, you gain 3 life.".to_owned(),
                on: carddsl::trigger::TriggerEvent::EntersBattlefield(
                    carddsl::trigger::ObjectEvent {
                        object: carddsl::selector::ObjectSelector {
                            this: Some(true),
                            ..carddsl::selector::ObjectSelector::default()
                        },
                    },
                ),
                condition: None,
                intervening_if: Some(carddsl::condition::Condition::WasKicked),
                optional: false,
                first_time_each_turn: false,
                targets: Vec::new(),
                effects: vec![carddsl::effect::Effect::GainLife(carddsl::effect::PlayerAmount {
                    player: carddsl::selector::Ref::Controller,
                    amount: crate::support::amount(3),
                })],
                zones: Vec::new(),
            }),
        ],
    );
    card.printed.mana_cost = Some("{G}".to_owned());
    let key = table.define(card);
    table.hand(YOU, &key)
}

#[test]
fn a_kicked_permanent_remembers_it_was_kicked() {
    let mut table = Table::new();
    let healer = healer(&mut table);
    table.lands(YOU, FOREST, 3);
    table.cast(healer);
    let DecisionRequest::PayAdditional(request) = table.request() else {
        panic!("three lands pay {{G}} and the kicker");
    };
    let kicker = request.options[0].id.clone();
    table.answer(&Decision::PayAdditional(engine::decision::IdsDecision { ids: vec![kicker] }));
    table.resolve();
    assert_eq!(table.state.player(YOU).life, 23, "CR 702.33d: the permanent was kicked");
}

#[test]
fn an_unkicked_permanent_does_not() {
    let mut table = Table::new();
    let healer = healer(&mut table);
    table.lands(YOU, FOREST, 1);
    table.cast(healer).resolve();
    assert_eq!(table.state.player(YOU).life, 20);
}

#[test]
fn flashback_casts_from_the_graveyard_for_its_cost_and_exiles_the_card() {
    // CR 702.34a.
    use engine::state::Zone;
    let mut table = Table::new();
    let mut card = crate::support::test_instant(
        "test:echo",
        Vec::new(),
        vec![carddsl::effect::Effect::GainLife(carddsl::effect::PlayerAmount {
            player: carddsl::selector::Ref::Controller,
            amount: crate::support::amount(2),
        })],
    );
    card.printed.mana_cost = Some("{G}".to_owned());
    card.abilities.push(carddsl::ability::Ability::Keyword(carddsl::ability::KeywordAbility {
        text: "Flashback {2}{G}".to_owned(),
        keyword: carddsl::keyword::Keyword::Flashback(carddsl::keyword::Flashback {
            cost: vec![carddsl::cost::Cost::Mana(carddsl::cost::ManaCost {
                mana: "{2}{G}".to_owned(),
            })],
        }),
    }));
    let key = table.define(card);
    let plain = table.define(crate::support::test_instant("test:plain", Vec::new(), Vec::new()));
    let mut echo = engine::state::ObjectId(0);
    let mut dead = engine::state::ObjectId(0);
    table.with_state(|state| {
        echo = state.add_object(key.clone(), YOU, Zone::Graveyard, false);
        dead = state.add_object(plain.clone(), YOU, Zone::Graveyard, false);
    });
    table.lands(YOU, FOREST, 2);
    assert!(!table.can(&engine::decision::cast_id(echo)), "two lands do not pay {{2}}{{G}}");
    assert!(!table.can(&engine::decision::cast_id(dead)), "no flashback, no cast from there");

    table.lands(YOU, FOREST, 1);
    table.cast(echo).resolve();
    assert_eq!(table.state.player(YOU).life, 22);
    assert_eq!(table.zone(echo), Some(Zone::Exile), "exiled instead of the graveyard");
}
