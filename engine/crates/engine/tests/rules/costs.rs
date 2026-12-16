//! CR 601.2b and 601.2h: costs a player makes choices inside — "sacrifice a
//! creature", "sacrifice a creature or pay {3}" — and the same costs asked for
//! in the middle of a resolution (CR 118.12).

use carddsl::ability::{Ability, ActivatedAbility};
use carddsl::amount::{Amount, BinaryAmount, CountAmount};
use carddsl::card::CardType;
use carddsl::condition::{Condition, ExistsCondition};
use carddsl::cost::{Cost, ManaCost, OneOfCost, SacrificeCost};
use carddsl::effect::{Effect, PlayerAmount, UnlessPays};
use carddsl::selector::{ObjectSelector, PlayerSelector, Ref};
use carddsl::static_effect::{CostModification, StaticEffect};
use engine::decision::{
    Decision, DecisionRequest, IdsDecision, YesNoDecision, activate_id, card_id, cast_id,
};
use engine::state::{ObjectId, Zone};

use crate::support::{
    THEM, Table, YOU, amount, statically, test_card, test_creature, test_instant,
};

const BEARS: &str = "fixture:grizzly-bears";
const FOREST: &str = "fixture:forest";

/// "Sacrifice a creature": the payer picks which.
fn sacrifice_a_creature() -> Cost {
    Cost::Sacrifice(SacrificeCost {
        what: None,
        selector: Some(ObjectSelector {
            types: vec![CardType::Creature],
            ..ObjectSelector::default()
        }),
    })
}

/// "Sacrifice a creature or pay {3}".
fn creature_or_three() -> Cost {
    Cost::OneOf(OneOfCost {
        options: vec![
            vec![sacrifice_a_creature()],
            vec![Cost::Mana(ManaCost { mana: "{3}".to_owned() })],
        ],
    })
}

/// A free instant that gains 5 life, with this additional cost.
fn spell_with(table: &mut Table, key: &str, cost: Cost) -> ObjectId {
    let mut card = test_instant(
        key,
        Vec::new(),
        vec![Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(5) })],
    );
    if let Some(Ability::Spell(spell)) = card.abilities.first_mut() {
        spell.additional_costs = vec![cost];
    }
    let key = table.define(card);
    table.hand(YOU, &key)
}

/// How many permanents are tapped.
fn tapped(table: &Table) -> usize {
    table.state.zones.battlefield.iter().filter(|it| table.state.object(**it).tapped).count()
}

#[test]
fn an_additional_sacrifice_needs_something_to_sacrifice() {
    let mut table = Table::new();
    let spell = spell_with(&mut table, "test:offering", sacrifice_a_creature());
    assert!(!table.can(&cast_id(spell)), "no creature, no cast (CR 601.2h)");

    let bears = table.board(YOU, BEARS);
    table.cast(spell).resolve();
    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "the only creature, so no question");
    assert_eq!(table.state.player(YOU).life, 25);
}

#[test]
fn the_payer_picks_what_is_sacrificed_and_only_their_own() {
    let mut table = Table::new();
    let spell = spell_with(&mut table, "test:offering", sacrifice_a_creature());
    let first = table.board(YOU, BEARS);
    let second = table.board(YOU, BEARS);
    let theirs = table.board(THEM, BEARS);

    table.cast(spell);
    let DecisionRequest::ChooseCards(request) = table.request().clone() else {
        panic!("expected a choice of what to sacrifice");
    };
    let offered: Vec<_> = request.choices.iter().map(|it| it.id.clone()).collect();
    assert_eq!(offered, vec![card_id(first), card_id(second)], "never the opponent's");
    table.answer(&Decision::choose_cards(&[card_id(second)])).resolve();

    assert_eq!(table.zone(second), Some(Zone::Graveyard));
    assert_eq!(table.zone(first), Some(Zone::Battlefield));
    assert_eq!(table.zone(theirs), Some(Zone::Battlefield));
}

#[test]
fn a_choice_of_costs_offers_only_what_can_be_paid() {
    let mut table = Table::new();
    let spell = spell_with(&mut table, "test:either", creature_or_three());
    table.lands(YOU, FOREST, 2);
    assert!(!table.can(&cast_id(spell)), "neither half can be paid");

    // Three lands and no creature: the mana half is the only one, so it is paid
    // without a question.
    table.lands(YOU, FOREST, 1);
    table.cast(spell).resolve();
    assert_eq!(table.state.player(YOU).life, 25);
    assert_eq!(tapped(&table), 3);
}

#[test]
fn a_choice_of_costs_is_asked_and_the_chosen_one_is_paid() {
    let mut table = Table::new();
    let spell = spell_with(&mut table, "test:either", creature_or_three());
    table.lands(YOU, FOREST, 3);
    let bears = table.board(YOU, BEARS);

    table.cast(spell);
    let DecisionRequest::ChooseMode(request) = table.request().clone() else {
        panic!("expected a choice between the costs");
    };
    assert_eq!(request.options.len(), 2);
    let first = request.options[0].id.clone();
    table.answer(&Decision::ChooseMode(IdsDecision { ids: vec![first] })).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Graveyard), "the creature paid for it");
    assert_eq!(tapped(&table), 0);
}

#[test]
fn an_ability_can_sacrifice_another_permanent() {
    let mut table = Table::new();
    let altar = test_card(
        "test:altar",
        "Artifact",
        vec![CardType::Artifact],
        vec![Ability::Activated(ActivatedAbility {
            text: "Sacrifice a creature: You gain 2 life.".to_owned(),
            costs: vec![sacrifice_a_creature()],
            targets: Vec::new(),
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: amount(2),
            })],
            modal: None,
            is_mana_ability: false,
            limit: None,
            zones: Vec::new(),
        })],
    );
    let altar = table.define(altar);
    let altar = table.board(YOU, &altar);
    let id = activate_id(altar, 0);
    assert!(!table.can(&id), "nothing to sacrifice");

    let bears = table.board(YOU, BEARS);
    table.act(&id).resolve();
    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.state.player(YOU).life, 22);
}

#[test]
fn a_resolution_asks_which_permanent_pays_its_tax() {
    let mut table = Table::new();
    // "Target opponent loses 3 life unless they sacrifice a creature."
    let punish = test_instant(
        "test:punish",
        Vec::new(),
        vec![Effect::UnlessPays(UnlessPays {
            player: Ref::EachOpponent,
            cost: vec![sacrifice_a_creature()],
            effects: vec![Effect::LoseLife(PlayerAmount {
                player: Ref::EachOpponent,
                amount: amount(3),
            })],
        })],
    );
    let punish = table.define(punish);
    let punish = table.hand(YOU, &punish);
    let first = table.board(THEM, BEARS);
    let second = table.board(THEM, BEARS);

    table.cast(punish);
    while !matches!(table.request(), DecisionRequest::YesNo(_)) {
        table.pass();
    }
    table.answer(&Decision::YesNo(YesNoDecision { yes: true }));
    let DecisionRequest::ChooseCards(request) = table.request().clone() else {
        panic!("expected a choice of what to sacrifice");
    };
    assert_eq!(request.player, THEM);
    table.answer(&Decision::choose_cards(&[card_id(first)])).resolve();

    assert_eq!(table.zone(first), Some(Zone::Graveyard));
    assert_eq!(table.zone(second), Some(Zone::Battlefield));
    assert_eq!(table.state.player(THEM).life, 20, "the tax was paid");
}

#[test]
fn a_sacrifice_naming_nothing_is_refused() {
    let card = test_creature(
        "test:nothing",
        1,
        1,
        vec![Ability::Activated(ActivatedAbility {
            text: "Sacrifice: draw.".to_owned(),
            costs: vec![Cost::Sacrifice(SacrificeCost { what: None, selector: None })],
            targets: Vec::new(),
            effects: Vec::new(),
            modal: None,
            is_mana_ability: false,
            limit: None,
            zones: Vec::new(),
        })],
    );
    assert!(!carddsl::validate(&card).is_empty());
}

/// A {3}{G} 4/4 that costs {1} less with this static on it.
fn discounted(
    table: &mut Table,
    key: &str,
    generic: Amount,
    condition: Option<Condition>,
) -> ObjectId {
    let mut ability = statically(StaticEffect::CostModification(CostModification {
        affects: ObjectSelector { this: Some(true), ..ObjectSelector::default() },
        caster: None,
        generic,
    }));
    if let Ability::Static(it) = &mut ability {
        it.condition = condition;
    }
    let mut card = test_creature(key, 4, 4, vec![ability]);
    card.printed.mana_cost = Some("{3}{G}".to_owned());
    card.printed.mana_value = 4;
    let key = table.define(card);
    table.hand(YOU, &key)
}

#[test]
fn a_spell_counts_its_own_discount_from_the_hand() {
    // CR 601.2f: "This spell costs {1} less to cast for each instant card in
    // your graveyard."
    let mut table = Table::new();
    let each_instant = Amount::Mul(BinaryAmount {
        left: Box::new(amount(-1)),
        right: Box::new(Amount::Count(CountAmount {
            of: ObjectSelector {
                zone: Some(Zone::Graveyard),
                controller: Some(PlayerSelector::You),
                types: vec![CardType::Instant],
                ..ObjectSelector::default()
            },
        })),
    });
    let terror = discounted(&mut table, "test:terror", each_instant, None);
    table.lands(YOU, FOREST, 2);
    assert!(!table.can(&cast_id(terror)), "three and a green from two lands");

    table.with_state(|state| {
        state.add_object("fixture:giant-growth".to_owned(), YOU, Zone::Graveyard, false);
        state.add_object("fixture:giant-growth".to_owned(), YOU, Zone::Graveyard, false);
        // The opponent's graveyard is not "your graveyard".
        state.add_object("fixture:giant-growth".to_owned(), THEM, Zone::Graveyard, false);
    });
    table.cast(terror).resolve();
    assert_eq!(table.zone(terror), Some(Zone::Battlefield), "two instants, so two cheaper");
}

#[test]
fn a_conditional_discount_is_asked_as_the_cost_is_worked_out() {
    // "This spell costs {1} less to cast if you control a Bear."
    let mut table = Table::new();
    let condition = Condition::Exists(ExistsCondition {
        selector: ObjectSelector {
            controller: Some(PlayerSelector::You),
            subtypes: vec!["Bear".to_owned()],
            ..ObjectSelector::default()
        },
    });
    let spell = discounted(&mut table, "test:wise", amount(-1), Some(condition));
    table.lands(YOU, FOREST, 3);
    table.board(THEM, BEARS);
    assert!(!table.can(&cast_id(spell)), "their Bear does not count");

    table.board(YOU, BEARS);
    table.cast(spell).resolve();
    assert_eq!(table.zone(spell), Some(Zone::Battlefield));
}

#[test]
fn a_permanents_own_discount_does_not_reach_other_spells() {
    let mut table = Table::new();
    let first = discounted(&mut table, "test:wise", amount(-1), None);
    let key = table.state.object(first).card.clone();
    table.board(YOU, &key);
    let second = table.hand(YOU, BEARS);
    table.lands(YOU, FOREST, 1);
    assert!(!table.can(&cast_id(second)), "Grizzly Bears still costs two");
}

#[test]
fn affinity_counts_the_casters_matching_permanents() {
    // CR 702.41a: "Affinity for Bears" on a {3}{G} spell.
    let mut table = Table::new();
    let affinity = Ability::Keyword(carddsl::ability::KeywordAbility {
        text: "Affinity for Bears".to_owned(),
        keyword: carddsl::keyword::Keyword::Affinity(carddsl::keyword::Affinity {
            selector: ObjectSelector {
                subtypes: vec!["Bear".to_owned()],
                ..ObjectSelector::default()
            },
        }),
    });
    let mut card = test_creature("test:claws", 4, 4, vec![affinity]);
    card.printed.mana_cost = Some("{3}{G}".to_owned());
    let key = table.define(card);
    let spell = table.hand(YOU, &key);
    table.lands(YOU, FOREST, 2);
    table.board(THEM, BEARS);
    table.board(YOU, BEARS);
    assert!(!table.can(&cast_id(spell)), "one Bear of mine leaves three to pay from two lands");

    table.board(YOU, BEARS);
    table.cast(spell).resolve();
    assert_eq!(table.zone(spell), Some(Zone::Battlefield), "two Bears leave two to pay");
}

/// "You may pay {1}. If you do, you gain 3 life."
fn offer(table: &mut Table) -> ObjectId {
    let card = test_instant(
        "test:offer",
        Vec::new(),
        vec![Effect::MayPay(UnlessPays {
            player: Ref::Controller,
            cost: vec![Cost::Mana(ManaCost { mana: "{1}".to_owned() })],
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: amount(3),
            })],
        })],
    );
    let key = table.define(card);
    table.hand(YOU, &key)
}

#[test]
fn a_cost_the_player_may_pay_does_its_effects_only_if_paid() {
    let mut table = Table::new();
    let first = offer(&mut table);
    let second = offer(&mut table);
    table.lands(YOU, FOREST, 1);

    table.cast(first);
    while !matches!(table.request(), DecisionRequest::YesNo(_)) {
        table.pass();
    }
    table.answer(&Decision::YesNo(YesNoDecision { yes: false })).resolve();
    assert_eq!(table.state.player(YOU).life, 20, "declined");

    table.cast(second);
    while !matches!(table.request(), DecisionRequest::YesNo(_)) {
        table.pass();
    }
    table.answer(&Decision::YesNo(YesNoDecision { yes: true })).resolve();
    assert_eq!(table.state.player(YOU).life, 23, "paid");
    assert_eq!(tapped(&table), 1);
}

#[test]
fn a_permanent_spell_pays_its_casting_cost_as_it_is_cast() {
    // CR 601.2f: "As an additional cost to cast this spell, sacrifice a
    // creature" on a creature card, which has no spell ability to carry it.
    let mut table = Table::new();
    let card = test_creature(
        "test:arbiter",
        3,
        3,
        vec![Ability::CastingCost(carddsl::ability::CastingCostAbility {
            text: "As an additional cost to cast this spell, sacrifice a creature.".to_owned(),
            costs: vec![sacrifice_a_creature()],
        })],
    );
    let key = table.define(card);
    let arbiter = table.hand(YOU, &key);
    assert!(!table.can(&cast_id(arbiter)), "no creature to sacrifice, no cast");

    let bears = table.board(YOU, BEARS);
    table.cast(arbiter).resolve();
    assert_eq!(table.zone(bears), Some(Zone::Graveyard));
    assert_eq!(table.zone(arbiter), Some(Zone::Battlefield));
}

/// "You may cast this card from your graveyard by removing three counters from
/// among creatures you control in addition to paying its other costs."
fn regrowing_wurm(table: &mut Table) -> ObjectId {
    use carddsl::cost::RemoveCountersAmongCost;
    use carddsl::static_effect::CastFromGraveyard;
    let permission = statically(StaticEffect::CastFromGraveyard(CastFromGraveyard {
        additional_costs: vec![Cost::RemoveCountersAmong(RemoveCountersAmongCost {
            selector: ObjectSelector {
                types: vec![CardType::Creature],
                ..ObjectSelector::default()
            },
            counter: None,
            amount: amount(3),
        })],
    }));
    let key = table.define(test_creature("test:regrowing-wurm", 5, 5, vec![permission]));
    let mut wurm = ObjectId(0);
    table.with_state(|state| wurm = state.add_object(key.clone(), YOU, Zone::Graveyard, false));
    wurm
}

/// Put `count` +1/+1 counters on a permanent, as if they had always been there.
fn with_counters(table: &mut Table, id: ObjectId, count: i32) {
    table.with_state(|state| {
        state.object_mut(id).counters.push(engine::state::CounterStack {
            kind: carddsl::amount::CounterKind::PlusOnePlusOne,
            count,
        });
    });
}

/// How many counters of every kind a permanent has.
fn counters_on(table: &Table, id: ObjectId) -> i32 {
    table.state.object(id).counters.iter().map(|it| it.count).sum()
}

#[test]
fn a_card_that_says_so_is_cast_from_the_graveyard_by_removing_counters_among_creatures() {
    // CR 601.2h: the counters are spread over the creatures, and with exactly
    // as many as the cost asks there is nothing to choose.
    let mut table = Table::new();
    let wurm = regrowing_wurm(&mut table);
    let bears = table.board(YOU, BEARS);
    let other = table.board(YOU, BEARS);
    with_counters(&mut table, bears, 2);
    assert!(!table.can(&cast_id(wurm)), "two counters do not pay for three");

    with_counters(&mut table, other, 1);
    table.cast(wurm).resolve();
    assert_eq!(table.zone(wurm), Some(Zone::Battlefield));
    assert_eq!(counters_on(&table, bears) + counters_on(&table, other), 0);
}

#[test]
fn the_payer_chooses_which_counters_go_when_there_are_more_than_enough() {
    let mut table = Table::new();
    let wurm = regrowing_wurm(&mut table);
    let bears = table.board(YOU, BEARS);
    let other = table.board(YOU, BEARS);
    with_counters(&mut table, bears, 2);
    with_counters(&mut table, other, 2);

    table.act(&cast_id(wurm));
    let DecisionRequest::ChooseCards(request) = table.request() else {
        panic!("four counters, three to take: the payer chooses");
    };
    assert_eq!(request.purpose, engine::decision::ChoosePurpose::RemoveCounters);
    assert_eq!((request.choices.len(), request.min, request.max), (4, 3, 3));
    // The first two are the first Grizzly Bears', the last two the other's.
    let ids: Vec<String> = [0, 2, 3].iter().map(|it| request.choices[*it].id.clone()).collect();
    table.answer(&Decision::choose_cards(&ids)).resolve();
    assert_eq!(table.zone(wurm), Some(Zone::Battlefield));
    assert_eq!((counters_on(&table, bears), counters_on(&table, other)), (1, 0));
}

#[test]
fn a_card_with_no_such_permission_stays_in_the_graveyard() {
    let mut table = Table::new();
    let key = table.define(test_creature("test:plain-wurm", 5, 5, Vec::new()));
    let mut wurm = ObjectId(0);
    table.with_state(|state| wurm = state.add_object(key.clone(), YOU, Zone::Graveyard, false));
    assert!(!table.can(&cast_id(wurm)));
}
