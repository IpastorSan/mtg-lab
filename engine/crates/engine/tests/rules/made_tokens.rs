//! The tokens an effect has just made, by name, and the mana value of the
//! spell that made a trigger go off (CR 202.3).

use carddsl::amount::{Amount, ManaValueOfAmount};
use carddsl::card::CardType;
use carddsl::duration::Duration;
use carddsl::effect::{CreateToken, Effect, GainKeyword};
use carddsl::keyword::Keyword;
use carddsl::selector::{PlayerSelector, Ref, TriggeredRef, VarRef};
use carddsl::trigger::{SpellEvent, TriggerEvent};
use engine::decision::Decision;
use engine::state::ObjectId;

use crate::support::{Table, YOU, test_creature, test_instant, triggered};

const FOREST: &str = "fixture:forest";
const GOBLIN: &str = "test:goblin-token";

/// "Whenever you cast a noncreature spell, create X 1/1 Goblin tokens, where X
/// is the mana value of that spell. They gain haste until end of turn."
fn ovika(table: &mut Table) {
    table.define(test_creature(GOBLIN, 1, 1, Vec::new()));
    let made = || Ref::Var(VarRef { name: "made".to_owned() });
    let key = table.define(test_creature(
        "test:ovika",
        5,
        5,
        vec![triggered(
            TriggerEvent::SpellCast(SpellEvent {
                caster: PlayerSelector::You,
                spell: carddsl::selector::ObjectSelector::default(),
                excluding_types: vec![CardType::Creature],
            }),
            vec![Effect::CreateToken(CreateToken {
                controller: Ref::Controller,
                token: GOBLIN.to_owned(),
                count: Amount::ManaValueOf(ManaValueOfAmount {
                    object: Ref::Triggered(TriggeredRef { var: "object".to_owned() }),
                }),
                tapped: false,
                bind: Some("made".to_owned()),
                effects: vec![Effect::GainKeyword(GainKeyword {
                    target: made(),
                    keywords: vec![Keyword::Haste],
                    duration: Duration::EndOfTurn,
                })],
            })],
        )],
    ));
    table.board(YOU, &key);
}

/// An instant that does nothing, at this cost.
fn spell(table: &mut Table, cost: &str, mana_value: u32) -> ObjectId {
    let mut card = test_instant("test:spell", Vec::new(), Vec::new());
    card.printed.mana_cost = Some(cost.to_owned());
    card.printed.mana_value = mana_value;
    let key = table.define(card);
    table.hand(YOU, &key)
}

/// The goblins on the battlefield, and whether each has haste.
fn goblins(table: &Table) -> Vec<bool> {
    table
        .state
        .zones
        .battlefield
        .iter()
        .filter(|id| table.state.object(**id).card == GOBLIN)
        .map(|id| {
            let it = engine::characteristics(&table.cards, &table.state, *id).unwrap();
            it.has(&Keyword::Haste)
        })
        .collect()
}

#[test]
fn the_tokens_an_effect_made_are_the_ones_its_bound_effects_change() {
    let mut table = Table::new();
    ovika(&mut table);
    table.lands(YOU, FOREST, 2);
    let spell = spell(&mut table, "{2}", 2);
    table.cast(spell).resolve();
    assert_eq!(goblins(&table), vec![true, true], "two goblins, both hasty");
}

#[test]
fn the_mana_value_of_a_spell_on_the_stack_counts_its_x() {
    // CR 202.3e: {X}{G} cast with X = 2 has a mana value of three.
    let mut table = Table::new();
    ovika(&mut table);
    table.lands(YOU, FOREST, 3);
    let spell = spell(&mut table, "{X}{G}", 1);
    table.cast(spell).answer(&Decision::choose_x(2)).resolve();
    assert_eq!(goblins(&table).len(), 3);
}
