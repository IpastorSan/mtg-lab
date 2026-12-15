//! CR 115.1 and 205: what a selector can describe — alternatives, supertypes and
//! the "non-" words.

use carddsl::card::{CardType, Supertype};
use carddsl::effect::{Destroy, Effect};
use carddsl::selector::{ObjectSelector, ObjectTarget, TargetSpec};
use engine::decision::{DecisionRequest, card_id};

use crate::support::{THEM, Table, YOU, selector, target, test_card, test_instant};

const BEARS: &str = "fixture:grizzly-bears";
const BLADE: &str = "fixture:bronze-blade";
const FOREST: &str = "fixture:forest";
const ANTHEM: &str = "fixture:anthem-of-champions";

/// An instant that destroys one target matching `selector`.
fn destroy(table: &mut Table, selector: ObjectSelector) -> engine::state::ObjectId {
    let key = table.define(test_instant(
        "test:destroy",
        vec![TargetSpec::Object(ObjectTarget { selector, up_to: None })],
        vec![Effect::Destroy(Destroy { target: target(0) })],
    ));
    table.hand(YOU, &key)
}

/// The ids a spell's first target request offers.
fn offered(table: &mut Table, spell: engine::state::ObjectId) -> Vec<String> {
    table.cast(spell);
    let DecisionRequest::ChooseTargets(request) = table.request() else {
        panic!("a targeted spell asks for its target");
    };
    request.legal.iter().map(|it| it.id.clone()).collect()
}

fn of_type(card_type: CardType) -> ObjectSelector {
    ObjectSelector { types: vec![card_type], ..selector() }
}

#[test]
fn creature_or_enchantment_offers_either_and_nothing_else() {
    let mut table = Table::new();
    // Mortify: "Destroy target creature or enchantment."
    let spell = destroy(
        &mut table,
        ObjectSelector {
            any_of: vec![of_type(CardType::Creature), of_type(CardType::Enchantment)],
            ..selector()
        },
    );
    let bears = table.board(THEM, BEARS);
    let anthem = table.board(THEM, ANTHEM);
    let blade = table.board(THEM, BLADE);

    let legal = offered(&mut table, spell);
    assert!(legal.contains(&card_id(bears)), "a creature is one of the two");
    assert!(legal.contains(&card_id(anthem)), "and an enchantment the other");
    assert!(!legal.contains(&card_id(blade)), "an artifact is neither");
}

#[test]
fn what_the_alternatives_share_is_said_once_outside_them() {
    let mut table = Table::new();
    // "Destroy target creature or enchantment an opponent controls."
    let spell = destroy(
        &mut table,
        ObjectSelector {
            controller: Some(carddsl::selector::PlayerSelector::Opponent),
            any_of: vec![of_type(CardType::Creature), of_type(CardType::Enchantment)],
            ..selector()
        },
    );
    let mine = table.board(YOU, BEARS);
    let theirs = table.board(THEM, BEARS);

    let legal = offered(&mut table, spell);
    assert_eq!(legal, [card_id(theirs)], "every outer field holds too, not just one alternative");
    assert!(!legal.contains(&card_id(mine)));
}

#[test]
fn a_supertype_is_part_of_what_a_selector_can_ask_for() {
    let mut table = Table::new();
    // CR 205.4a: "basic" is a supertype, and a basic land card has it.
    let spell = destroy(
        &mut table,
        ObjectSelector {
            types: vec![CardType::Land],
            supertypes: vec![Supertype::Basic],
            ..selector()
        },
    );
    let wastes = table.define(test_card("test:nonbasic", "Land", vec![CardType::Land], Vec::new()));
    let forest = table.board(THEM, FOREST);
    let nonbasic = table.board(THEM, &wastes);

    let legal = offered(&mut table, spell);
    assert!(legal.contains(&card_id(forest)));
    assert!(!legal.contains(&card_id(nonbasic)), "a land with no supertype is not basic");
}

#[test]
fn a_non_word_rules_out_a_type_a_subtype_or_a_keyword() {
    let mut table = Table::new();
    let bears = table.board(THEM, BEARS);
    let crow = table.board(THEM, "fixture:storm-crow");
    let giant = table.board(THEM, "fixture:hill-giant");
    let blade = table.board(THEM, BLADE);
    let forest = table.board(THEM, FOREST);

    // Banishing Light: "target nonland permanent".
    let nonland = ObjectSelector { excluding_types: vec![CardType::Land], ..selector() };
    // Fiendish Panda: "non-Bear creature".
    let non_bear = ObjectSelector {
        excluding_subtypes: vec!["Bear".to_owned()],
        ..of_type(CardType::Creature)
    };
    // Siege Dragon: "creature without flying".
    let grounded = ObjectSelector {
        excluding_keywords: vec![carddsl::keyword::Keyword::Flying],
        ..of_type(CardType::Creature)
    };

    let matching = |table: &Table, selector: &ObjectSelector| {
        let scope = engine::frames::Scope::new(None, YOU);
        engine::layers::matching(&table.cards, &table.state, scope, selector).expect("a selector")
    };
    let nonland = matching(&table, &nonland);
    assert!(nonland.contains(&blade) && nonland.contains(&bears), "CR 205.4b: all but a land");
    assert!(!nonland.contains(&forest));
    assert_eq!(matching(&table, &non_bear), [crow, giant], "every creature but the Bear");
    assert_eq!(matching(&table, &grounded), [bears, giant], "every creature but the flyer");
}
