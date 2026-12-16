//! Separating cards into piles, and a player choosing one of them.

use carddsl::effect::{Effect, SeparatePiles};
use carddsl::selector::{Ref, Zone as SelectorZone};
use engine::decision::{Decision, DecisionRequest, IdsDecision, card_id};
use engine::state::{ObjectId, Zone};

use crate::support::{THEM, Table, YOU, amount, test_instant};

/// "Look at the top five cards of your library and separate them into a
/// face-down pile and a face-up pile. An opponent chooses one of those piles.
/// Put that pile into your hand and the other into your graveyard."
fn curate(table: &mut Table) -> ObjectId {
    let key = table.define(test_instant(
        "test:curate",
        Vec::new(),
        vec![Effect::SeparatePiles(SeparatePiles {
            player: Ref::Controller,
            count: amount(5),
            chooser: Ref::Opponent,
            face_down: true,
            chosen_to: SelectorZone::Hand,
            other_to: SelectorZone::Graveyard,
        })],
    ));
    table.hand(YOU, &key)
}

/// Choose one of the two piles.
fn pile(n: usize) -> Decision {
    Decision::ChooseMode(IdsDecision { ids: vec![engine::cast::mode_id(n)] })
}

/// The five cards it looks at.
fn top_five(table: &Table) -> Vec<ObjectId> {
    table.state.player(YOU).library.iter().take(5).copied().collect()
}

/// Cast it and put the first two cards in the face-down pile.
fn separate(table: &mut Table) -> (Vec<ObjectId>, Vec<ObjectId>) {
    let top = top_five(table);
    let spell = curate(table);
    table.cast(spell);
    while !matches!(table.request(), DecisionRequest::ChooseCards(_)) {
        table.pass();
    }
    let DecisionRequest::ChooseCards(request) = table.request() else { unreachable!() };
    assert_eq!(request.player, YOU, "the controller separates");
    assert_eq!(request.choices.len(), 5);
    let down: Vec<String> = top[..2].iter().map(|id| card_id(*id)).collect();
    table.answer(&Decision::choose_cards(&down));
    (top[..2].to_vec(), top[2..].to_vec())
}

#[test]
fn the_chooser_sees_the_face_up_pile_and_only_counts_the_face_down_one() {
    let mut table = Table::new();
    let _ = separate(&mut table);
    let DecisionRequest::ChooseMode(request) = table.request().clone() else {
        panic!("the opponent chooses a pile");
    };
    assert_eq!(request.player, THEM);
    assert_eq!(request.options.len(), 2);
    assert_eq!(request.options[0].text, "The face-down pile (2 card(s))");
    assert!(request.options[1].text.starts_with("The face-up pile: "));
}

#[test]
fn the_chosen_pile_and_the_other_each_go_where_the_effect_says() {
    let mut table = Table::new();
    let (down, up) = separate(&mut table);
    table.answer(&pile(1)).resolve();
    for id in up {
        assert_eq!(table.zone(id), Some(Zone::Hand), "the chosen, face-up pile");
    }
    for id in down {
        assert_eq!(table.zone(id), Some(Zone::Graveyard), "the other one");
    }
}

#[test]
fn either_pile_may_be_empty() {
    let mut table = Table::new();
    let top = top_five(&table);
    let spell = curate(&mut table);
    table.cast(spell);
    while !matches!(table.request(), DecisionRequest::ChooseCards(_)) {
        table.pass();
    }
    table.answer(&Decision::choose_cards(&[]));
    table.answer(&pile(0)).resolve();
    for id in top {
        assert_eq!(table.zone(id), Some(Zone::Graveyard), "the empty pile went to hand");
    }
}
