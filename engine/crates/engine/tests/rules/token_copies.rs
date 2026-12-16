//! CR 707.2 and 707.9b: a token that is a copy of a card, with an exception —
//! and the graveyard cards that were put there this turn.

use carddsl::card::CardType;
use carddsl::effect::{CreateTokenCopy, Destroy, Effect, Exile};
use carddsl::selector::{ObjectSelector, ObjectTarget, Ref, TargetSpec, Zone as SelectorZone};
use engine::decision::cast_id;
use engine::state::{ObjectId, Zone};

use crate::support::{Table, YOU, target, target_creature, test_instant};

const BEARS: &str = "fixture:grizzly-bears";

/// "Exile target creature card from a graveyard that was put there this turn.
/// Create a token that's a copy of it, except it's a Nightmare in addition to
/// its other types." — as an instant, for the test.
fn harvest(table: &mut Table) -> ObjectId {
    let selector = ObjectSelector {
        zone: Some(SelectorZone::Graveyard),
        types: vec![CardType::Creature],
        put_into_graveyard_this_turn: Some(true),
        ..ObjectSelector::default()
    };
    let key = table.define(test_instant(
        "test:harvest",
        vec![TargetSpec::Object(ObjectTarget { selector, up_to: None })],
        vec![
            Effect::CreateTokenCopy(CreateTokenCopy {
                of: target(0),
                controller: Ref::Controller,
                add_subtypes: vec!["Nightmare".to_owned()],
            }),
            Effect::Exile(Exile { target: target(0), until: None }),
        ],
    ));
    table.hand(YOU, &key)
}

/// Destroy a creature now, so its card is put into the graveyard this turn.
fn kill(table: &mut Table, creature: ObjectId) {
    let key = table.define(test_instant(
        "test:destroy",
        vec![target_creature()],
        vec![Effect::Destroy(Destroy { target: target(0) })],
    ));
    let spell = table.hand(YOU, &key);
    table.cast(spell).target(creature).resolve();
}

/// The one token on the battlefield.
fn the_token(table: &Table) -> ObjectId {
    let tokens: Vec<ObjectId> = table
        .state
        .zones
        .battlefield
        .iter()
        .copied()
        .filter(|id| table.state.object(*id).token)
        .collect();
    assert_eq!(tokens.len(), 1, "one token was made");
    tokens[0]
}

#[test]
fn a_token_copy_of_a_card_is_that_card_with_the_exception_added() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    kill(&mut table, bears);
    let card = table.state.player(YOU).graveyard[0];
    let spell = harvest(&mut table);
    table.cast(spell).target(card).resolve();

    assert_eq!(table.zone(card), Some(Zone::Exile));
    let token = the_token(&table);
    assert_eq!(table.state.object(token).card, BEARS, "its copiable values are the card's");
    assert_eq!(table.pt(token), (2, 2));
    let it = engine::characteristics(&table.cards, &table.state, token).unwrap();
    assert!(it.subtypes.iter().any(|it| it == "Bear"), "its own types stay");
    assert!(it.subtypes.iter().any(|it| it == "Nightmare"), "and it is a Nightmare as well");
}

#[test]
fn a_card_that_was_in_the_graveyard_before_this_turn_is_not_a_target() {
    let mut table = Table::new();
    table.with_state(|state| {
        state.add_object(BEARS.to_owned(), YOU, Zone::Graveyard, false);
    });
    let spell = harvest(&mut table);
    assert!(!table.can(&cast_id(spell)), "nothing was put there this turn");
}
