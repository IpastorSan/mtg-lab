//! The top of a library a static ability opens: looking at it, casting from
//! it, and spending mana of any type on what is cast (CR 401.2, 609.4b).

use carddsl::card::CardType;
use carddsl::selector::{ObjectSelector, PlayerSelector};
use carddsl::static_effect::{PlayerRule, PlayerSpells, StaticEffect};
use engine::decision::cast_id;
use engine::state::{ObjectId, Zone};

use crate::support::{THEM, Table, YOU, statically, test_card, test_creature};

const PLAINS: &str = "fixture:plains";

/// "You may look at the top card of your library any time. You may cast
/// creature spells from the top of your library. You can spend mana of any
/// type to cast creature spells." — or only some of it.
fn menagerie(table: &mut Table, look: bool, cast: bool, any_type: bool) -> ObjectId {
    let creatures = || PlayerSpells {
        players: PlayerSelector::You,
        spells: ObjectSelector { types: vec![CardType::Creature], ..ObjectSelector::default() },
    };
    let mut abilities = Vec::new();
    if look {
        abilities.push(statically(StaticEffect::LookAtTopOfLibrary(PlayerRule {
            players: PlayerSelector::You,
        })));
    }
    if cast {
        abilities.push(statically(StaticEffect::CastFromLibraryTop(creatures())));
    }
    if any_type {
        abilities.push(statically(StaticEffect::SpendManaAsAnyType(creatures())));
    }
    let key = table.define(test_card(
        "test:menagerie",
        "Enchantment",
        vec![CardType::Enchantment],
        abilities,
    ));
    table.board(YOU, &key)
}

/// A creature that costs `{G}{G}`.
fn green_bear(table: &mut Table) -> String {
    let mut card = test_creature("test:green-bear", 2, 2, Vec::new());
    card.printed.mana_cost = Some("{G}{G}".to_owned());
    card.printed.mana_value = 2;
    table.define(card)
}

/// Put a card on top of a player's library.
fn on_top(table: &mut Table, player: engine::PlayerId, key: &str) -> ObjectId {
    let mut id = ObjectId(0);
    table.with_state(|state| {
        id = state.add_object(key.to_owned(), player, Zone::Library, false);
        let library = &mut state.player_mut(player).library;
        library.retain(|it| *it != id);
        library.insert(0, id);
    });
    id
}

#[test]
fn a_player_who_may_look_at_the_top_of_their_library_sees_it_and_nobody_else_does() {
    let mut table = Table::new();
    let top = table.state.player(YOU).library[0];
    let mine = engine::view_for(&table.cards, &table.state, YOU);
    assert!(mine.players[0].library_top.is_none(), "the order is nobody's business");

    menagerie(&mut table, true, false, false);
    let mine = engine::view_for(&table.cards, &table.state, YOU);
    assert_eq!(mine.players[0].library_top.as_ref().map(|it| it.object.id), Some(top));
    let theirs = engine::view_for(&table.cards, &table.state, THEM);
    assert!(theirs.players.iter().all(|it| it.library_top.is_none()), "nor is it theirs");
}

#[test]
fn a_creature_spell_is_cast_from_the_top_of_the_library() {
    let mut table = Table::new();
    menagerie(&mut table, true, true, false);
    let bear = table.define({
        let mut card = test_creature("test:white-bear", 2, 2, Vec::new());
        card.printed.mana_cost = Some("{W}".to_owned());
        card
    });
    let bear = on_top(&mut table, YOU, &bear);
    table.lands(YOU, PLAINS, 1);
    table.cast(bear).resolve();
    assert_eq!(table.zone(bear), Some(Zone::Battlefield));
}

#[test]
fn only_the_spells_it_names_are_cast_from_the_library() {
    let mut table = Table::new();
    menagerie(&mut table, true, true, false);
    let land = on_top(&mut table, YOU, PLAINS);
    assert!(!table.options().iter().any(|it| it.object == Some(land)), "a land is not a spell");
    let mut table = Table::new();
    menagerie(&mut table, true, false, false);
    let bear = green_bear(&mut table);
    let bear = on_top(&mut table, YOU, &bear);
    table.lands(YOU, "fixture:forest", 2);
    assert!(!table.can(&cast_id(bear)), "looking is not casting");
}

#[test]
fn mana_of_any_type_pays_for_the_spells_it_names() {
    // CR 609.4b: two Plains pay {G}{G} for a creature, and nothing else.
    let mut table = Table::new();
    let bear = green_bear(&mut table);
    let bear = table.hand(YOU, &bear);
    table.lands(YOU, PLAINS, 2);
    assert!(!table.can(&cast_id(bear)), "white mana is white mana");

    menagerie(&mut table, false, false, true);
    table.cast(bear).resolve();
    assert_eq!(table.zone(bear), Some(Zone::Battlefield));
}
