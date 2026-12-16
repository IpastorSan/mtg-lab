//! Paying for things: the auto-tapper, and paying by hand when it is declined.

use engine::decision::{CHOOSE_MANUALLY, DecisionRequest, cast_id, mana_ability_id};
use engine::state::{ObjectId, Zone};

use crate::support::{Table, YOU};

const CAPTAIN: &str = "fixture:veteran-captain";
const FOREST: &str = "fixture:forest";
const PLAINS: &str = "fixture:plains";

#[test]
fn auto_tap_pays_one_white_white_from_two_plains_and_a_forest() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 1);

    table.cast(captain);

    assert_eq!(table.zone(captain), Some(Zone::Stack));
    assert_eq!(tapped(&table).len(), 3, "{{1}}{{W}}{{W}} is every land they had");
    assert!(table.state.player(YOU).mana_pool.is_empty(), "and nothing is left floating");
}

#[test]
fn auto_tap_refuses_when_the_colours_are_short() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 1);
    table.lands(YOU, FOREST, 2);

    assert!(!table.can(&cast_id(captain)), "three mana, but only one of them white");
    assert!(tapped(&table).is_empty(), "and a refusal taps nothing");
}

#[test]
fn a_player_who_declines_the_auto_tapper_is_asked_which_lands_to_use() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 2);

    // With more lands than the cost needs there is a real choice to make, so the
    // manual option is on offer next to the automatic one.
    let manual = format!("{}:{CHOOSE_MANUALLY}", cast_id(captain));
    assert!(table.can(&cast_id(captain)));
    assert!(table.can(&manual));

    table.act(&manual);
    let DecisionRequest::PayMana(request) = table.request() else {
        panic!("declining the auto-tapper asks for the mana");
    };
    assert_eq!(request.remaining, "{1}{W}{W}");
    assert_eq!(request.options.len(), 4, "every mana ability they could activate");

    // Named the way the request spells them, which is the only way it accepts.
    let chosen: Vec<String> = request.options.iter().take(3).map(|it| it.id.clone()).collect();
    table.answer(&engine::Decision::pay_mana(&chosen));

    assert_eq!(table.zone(captain), Some(Zone::Stack));
    assert_eq!(tapped(&table).len(), 3, "exactly the three they named");
}

#[test]
fn a_manual_payment_that_does_not_cover_the_cost_is_refused() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 2);

    table.act(&format!("{}:{CHOOSE_MANUALLY}", cast_id(captain)));
    let lands = table.state.zones.battlefield.clone();
    // The two Forests and one Plains: three mana, one white pip short.
    let chosen = vec![
        mana_ability_id(lands[0], 0, "W"),
        mana_ability_id(lands[2], 0, "G"),
        mana_ability_id(lands[3], 0, "G"),
    ];

    let refused = engine::advance(
        &table.cards,
        table.state.clone(),
        Some(engine::Decision::pay_mana(&chosen)),
    );

    assert!(
        matches!(refused, Err(engine::EngineError::IllegalDecision { .. })),
        "the engine checks a hand-made plan the same way it checks its own"
    );
}

#[test]
fn a_pay_mana_request_carries_a_set_that_pays_it() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 2);

    table.act(&format!("{}:{CHOOSE_MANUALLY}", cast_id(captain)));
    let DecisionRequest::PayMana(request) = table.request() else {
        panic!("declining the auto-tapper asks for the mana");
    };
    // Two Forests are one kind of land, so there is one plan, not two.
    assert_eq!(request.plans.len(), 1, "{:?}", request.plans);
    let payable = request.plans[0].clone();

    // Three of the four abilities, not all four: the subset is what pays
    // {1}{W}{W}, and both Plains are in it because nothing else makes white.
    assert_eq!(payable.len(), 3, "{payable:?}");
    let plains: Vec<String> = table
        .state
        .zones
        .battlefield
        .iter()
        .take(2)
        .map(|it| mana_ability_id(*it, 0, "W"))
        .collect();
    for white in &plains {
        assert!(payable.contains(white), "{white} makes the white this cost needs: {payable:?}");
    }

    // And it is an answer, not a suggestion: the engine takes it.
    table.answer(&engine::Decision::pay_mana(&payable));
    assert_eq!(table.zone(captain), Some(Zone::Stack));
    assert_eq!(tapped(&table).len(), 3, "exactly the three the request named");
}

#[test]
fn one_source_cannot_be_tapped_twice_in_one_payment() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 2);

    table.act(&format!("{}:{CHOOSE_MANUALLY}", cast_id(captain)));
    let lands = table.state.zones.battlefield.clone();
    // One Plains named twice and a Forest: three ids, but only two sources, so
    // one `{T}` would have to make two mana.
    let chosen = vec![
        mana_ability_id(lands[0], 0, "W"),
        mana_ability_id(lands[0], 0, "W"),
        mana_ability_id(lands[2], 0, "G"),
    ];

    let refused = engine::advance(
        &table.cards,
        table.state.clone(),
        Some(engine::Decision::pay_mana(&chosen)),
    );

    assert!(
        matches!(refused, Err(engine::EngineError::IllegalDecision { .. })),
        "a land taps once, whatever a pilot names"
    );
}

#[test]
fn every_plan_a_pay_mana_request_offers_pays_exactly() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 3);
    table.lands(YOU, FOREST, 1);

    table.act(&format!("{}:{CHOOSE_MANUALLY}", cast_id(captain)));
    let DecisionRequest::PayMana(request) = table.request() else {
        panic!("declining the auto-tapper asks for the mana");
    };
    // {1}{W}{W} out of three Plains and a Forest: the generic pip is the third
    // Plains or the Forest, and the solver's choice comes first.
    let plans = request.plans.clone();
    assert_eq!(plans.len(), 2, "{plans:?}");
    let forest = mana_ability_id(table.state.zones.battlefield[3], 0, "G");
    assert!(!plans[0].contains(&forest), "the solver spends a basic it has more of: {plans:?}");
    assert!(plans[1].contains(&forest), "{plans:?}");

    for plan in &plans {
        let state = paid_with(&table, plan);
        assert_eq!(state.object(captain).zone, Zone::Stack, "{plan:?} casts it");
        let tapped = state.zones.battlefield.iter().filter(|it| state.object(**it).tapped);
        assert_eq!(tapped.count(), plan.len(), "{plan:?} taps what it names");
        assert!(
            state.player(YOU).mana_pool.is_empty(),
            "{plan:?} pays the cost exactly, with nothing left floating"
        );
    }
}

#[test]
fn floating_mana_is_on_the_view_and_off_what_remains_to_pay() {
    let mut table = Table::new();
    let captain = table.hand(YOU, CAPTAIN);
    table.lands(YOU, PLAINS, 2);
    table.lands(YOU, FOREST, 2);
    table.state.player_mut(YOU).mana_pool.add(engine::mana::Mana::White, 1);

    let view = engine::view_for(&table.cards, &table.state, YOU);
    assert_eq!(view.players[YOU.0 as usize].pool, "{W}", "any prompt can say what is floating");

    table.act(&format!("{}:{CHOOSE_MANUALLY}", cast_id(captain)));
    let DecisionRequest::PayMana(request) = table.request() else {
        panic!("declining the auto-tapper asks for the mana");
    };
    assert_eq!(request.remaining, "{1}{W}", "the floating {{W}} pays one white pip");
    let plans = request.plans.clone();
    assert!(plans.iter().all(|plan| plan.len() == 2), "two lands, not three: {plans:?}");
    for plan in &plans {
        let state = paid_with(&table, plan);
        assert_eq!(state.object(captain).zone, Zone::Stack, "{plan:?} casts it");
        assert!(state.player(YOU).mana_pool.is_empty(), "{plan:?} leaves nothing");
    }
}

/// The game after answering the pending `payMana` with this plan, which the
/// engine must take.
fn paid_with(table: &Table, plan: &[String]) -> engine::GameState {
    engine::advance(&table.cards, table.state.clone(), Some(engine::Decision::pay_mana(plan)))
        .unwrap_or_else(|error| panic!("{plan:?} was refused: {error}"))
        .state
}

/// Every tapped permanent on the battlefield.
fn tapped(table: &Table) -> Vec<ObjectId> {
    table
        .state
        .zones
        .battlefield
        .iter()
        .copied()
        .filter(|it| table.state.object(*it).tapped)
        .collect()
}

/// "{T}: Add {W}. Spend this mana only to cast an Angel spell." on a land, so
/// that it is never summoning sick.
fn angel_shrine(table: &mut Table) -> ObjectId {
    use carddsl::ability::{Ability, ActivatedAbility};
    use carddsl::card::CardType;
    use carddsl::cost::Cost;
    use carddsl::effect::{AddMana, Effect};
    use carddsl::selector::{ObjectSelector, Ref};
    let ability = Ability::Activated(ActivatedAbility {
        text: "{T}: Add {W}. Spend this mana only to cast an Angel spell.".to_owned(),
        costs: vec![Cost::Tap],
        targets: Vec::new(),
        effects: vec![Effect::AddMana(AddMana {
            player: Ref::Controller,
            mana: "{W}".to_owned(),
            spend_only: Some(ObjectSelector {
                subtypes: vec!["Angel".to_owned()],
                ..ObjectSelector::default()
            }),
        })],
        modal: None,
        is_mana_ability: true,
        limit: None,
        zones: Vec::new(),
    });
    let key = table.define(crate::support::test_card(
        "test:angel-shrine",
        "Land",
        vec![CardType::Land],
        vec![ability],
    ));
    table.board(YOU, &key)
}

/// A one-mana white creature, an Angel or not.
fn one_drop(table: &mut Table, key: &str, angel: bool) -> ObjectId {
    let mut card = crate::support::test_creature(key, 1, 1, Vec::new());
    card.printed.mana_cost = Some("{W}".to_owned());
    card.printed.mana_value = 1;
    if angel {
        card.printed.subtypes = vec!["Angel".to_owned()];
    }
    let key = table.define(card);
    table.hand(YOU, &key)
}

#[test]
fn restricted_mana_pays_only_for_the_spells_it_names() {
    // CR 106.6: "spend this mana only to cast an Angel spell".
    let mut table = Table::new();
    let shrine = angel_shrine(&mut table);
    let angel = one_drop(&mut table, "test:little-angel", true);
    let squire = one_drop(&mut table, "test:little-squire", false);

    assert!(!table.can(&cast_id(squire)), "the shrine's mana is not for a non-Angel");
    assert!(table.can(&cast_id(angel)));
    table.cast(angel);
    assert_eq!(table.zone(angel), Some(Zone::Stack));
    assert!(table.state.object(shrine).tapped);
}

#[test]
fn restricted_mana_is_never_offered_for_anything_but_a_spell() {
    let mut table = Table::new();
    angel_shrine(&mut table);
    let sources = engine::mana::mana_sources(&table.cards, &table.state, YOU).expect("sources");
    assert!(sources.is_empty(), "nothing but an Angel spell may spend it");
}
