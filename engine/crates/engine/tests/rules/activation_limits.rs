//! CR 602.5b: "activate only once" and "activate only once each turn".

use carddsl::ability::{Ability, ActivatedAbility, ActivationLimit, LimitPeriod};
use carddsl::card::CardType;
use carddsl::effect::{Effect, PlayerAmount};
use carddsl::selector::Ref;
use engine::decision::activate_id;
use engine::state::ObjectId;

use crate::support::{Table, YOU, amount, test_card};

/// A free "you gain 1 life" artifact ability with this limit.
fn fountain(table: &mut Table, per: LimitPeriod) -> ObjectId {
    let card = test_card(
        "test:fountain",
        "Artifact",
        vec![CardType::Artifact],
        vec![Ability::Activated(ActivatedAbility {
            text: "You gain 1 life. Activate only once.".to_owned(),
            costs: Vec::new(),
            targets: Vec::new(),
            effects: vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: amount(1),
            })],
            modal: None,
            is_mana_ability: false,
            limit: Some(ActivationLimit { times: 1, per }),
        })],
    );
    let key = table.define(card);
    table.board(YOU, &key)
}

#[test]
fn once_is_once_for_the_whole_game() {
    let mut table = Table::new();
    let fountain = fountain(&mut table, LimitPeriod::Game);
    let id = activate_id(fountain, 0);
    table.act(&id).resolve();
    assert_eq!(table.state.player(YOU).life, 21);
    assert!(!table.can(&id), "already activated");

    table.next_turn().next_turn();
    assert!(!table.can(&id), "still not, on a later turn");
}

#[test]
fn once_each_turn_comes_back_next_turn() {
    let mut table = Table::new();
    let fountain = fountain(&mut table, LimitPeriod::Turn);
    let id = activate_id(fountain, 0);
    table.act(&id).resolve();
    assert!(!table.can(&id));

    table.next_turn().next_turn();
    assert!(table.can(&id), "a new turn, a new activation");
}
