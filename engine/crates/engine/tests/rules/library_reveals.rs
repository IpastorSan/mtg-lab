//! Effects that turn over the top of a library and keep some of it: "reveal
//! until" and "look at the top N, take one, the rest on the bottom".

use carddsl::card::CardType;
use carddsl::effect::{Effect, LookAtTop, RevealUntil};
use carddsl::selector::{ObjectSelector, Ref, Zone as CardZone};
use engine::decision::{Decision, DecisionRequest, card_id};
use engine::state::{ObjectId, Zone};

use crate::support::{Table, YOU, amount, test_instant};

const BEARS: &str = "fixture:grizzly-bears";
const FOREST: &str = "fixture:forest";

/// Replace your library with these cards, top first.
fn library(table: &mut Table, keys: &[&str]) -> Vec<ObjectId> {
    table.with_state(|state| state.player_mut(YOU).library.clear());
    let mut ids = Vec::new();
    table.with_state(|state| {
        for key in keys {
            ids.push(state.add_object((*key).to_owned(), YOU, Zone::Library, false));
        }
    });
    ids
}

fn creature() -> ObjectSelector {
    ObjectSelector { types: vec![CardType::Creature], ..ObjectSelector::default() }
}

#[test]
fn reveal_until_takes_the_first_match_and_bottoms_the_rest() {
    let mut table = Table::new();
    let key = table.define(test_instant(
        "test:spin",
        Vec::new(),
        vec![Effect::RevealUntil(RevealUntil {
            player: Ref::Controller,
            selector: creature(),
            to: CardZone::Hand,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let ids = library(&mut table, &[FOREST, FOREST, BEARS, FOREST]);

    table.cast(spell).resolve();

    assert_eq!(table.zone(ids[2]), Some(Zone::Hand), "the first creature");
    let library = table.state.player(YOU).library.clone();
    assert_eq!(library.first(), Some(&ids[3]), "the unrevealed card is now on top");
    assert_eq!(library.len(), 3);
    assert!(library[1..].contains(&ids[0]) && library[1..].contains(&ids[1]), "the rest below");
}

#[test]
fn look_at_top_takes_up_to_one_match_and_bottoms_the_rest() {
    let mut table = Table::new();
    let key = table.define(test_instant(
        "test:loot",
        Vec::new(),
        vec![Effect::LookAtTop(LookAtTop {
            player: Ref::Controller,
            count: amount(3),
            selector: creature(),
            up_to: amount(1),
            to: CardZone::Battlefield,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let ids = library(&mut table, &[FOREST, BEARS, BEARS, FOREST]);

    table.cast(spell).pass_until("chooseCards");
    let DecisionRequest::ChooseCards(request) = table.request().clone() else {
        panic!("expected a choice among the creatures looked at");
    };
    let offered: Vec<_> = request.choices.iter().map(|it| it.id.clone()).collect();
    assert_eq!(offered, vec![card_id(ids[1]), card_id(ids[2])], "only the matches");
    assert_eq!((request.min, request.max), (0, 1), "a may");
    table.answer(&Decision::choose_cards(&[card_id(ids[2])])).resolve();

    assert_eq!(table.zone(ids[2]), Some(Zone::Battlefield));
    let library = table.state.player(YOU).library.clone();
    assert_eq!(library.first(), Some(&ids[3]), "the fourth card was never looked at");
    assert_eq!(library.len(), 3);
}
