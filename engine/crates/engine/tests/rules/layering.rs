//! CR 613: what a permanent currently is, and what happens when that changes.

use carddsl::keyword::Keyword;

use crate::support::{THEM, Table, YOU};

const ANTHEM: &str = "fixture:anthem-of-champions";
const BEARS: &str = "fixture:grizzly-bears";
const CAPTAIN: &str = "fixture:veteran-captain";
const CROW: &str = "fixture:storm-crow";
const FOREST: &str = "fixture:forest";
const GROWTH: &str = "fixture:giant-growth";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

#[test]
fn a_creature_with_nothing_on_it_is_what_is_printed_on_it() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let crow = table.board(YOU, CROW);

    assert_eq!(table.pt(bears), (2, 2));
    let crow = engine::characteristics(&table.cards, &table.state, crow).expect("a fixture");
    assert_eq!((crow.power, crow.toughness), (1, 1));
    assert!(crow.has(&Keyword::Flying), "layer 6 starts from the printed keywords");
}

#[test]
fn an_anthem_pumps_the_creatures_its_controller_has() {
    let mut table = Table::new();
    let mine = table.board(YOU, BEARS);
    let theirs = table.board(THEM, BEARS);
    table.board(YOU, ANTHEM);

    assert_eq!(table.pt(mine), (3, 3), "creatures you control get +1/+1");
    assert_eq!(table.pt(theirs), (2, 2), "and nobody else's do");
}

#[test]
fn killing_the_anthem_takes_the_bonus_away_again() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    let captain = table.board(YOU, CAPTAIN);
    table.hand(THEM, STRIKE);
    table.lands(THEM, MOUNTAIN, 2);

    assert_eq!(table.pt(bears), (3, 3), "the captain pumps the rest of the team");
    assert_eq!(table.pt(captain), (2, 2), "and not itself: `other creatures`");

    // Their turn to act: pass, then burn the captain down.
    let strike = table.state.player(THEM).hand[0];
    table.pass().act(&engine::decision::cast_id(strike));
    table.target(captain).resolve();

    assert_eq!(table.zone(captain), Some(engine::state::Zone::Graveyard));
    assert_eq!(table.pt(bears), (2, 2), "a derived characteristic goes back on its own");
}

#[test]
fn a_pump_adds_to_an_anthem_and_wears_off_at_cleanup() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    table.board(YOU, ANTHEM);
    let growth = table.hand(YOU, GROWTH);
    table.lands(YOU, FOREST, 1);

    table.cast(growth).target(bears).resolve();
    // Layer 7c applies both modifiers in timestamp order; they add up, and
    // nothing in v0 *sets* power and toughness, so 7b never has an opinion.
    assert_eq!(table.pt(bears), (6, 6));

    table.next_turn();
    assert_eq!(table.pt(bears), (3, 3), "CR 514.2: `until end of turn` ends at cleanup");
    assert!(table.state.effects.is_empty(), "and the floating effect is gone with it");
}

#[test]
fn counters_are_layer_seven_d_on_top_of_everything_else() {
    let mut table = Table::new();
    let bears = table.board(YOU, BEARS);
    table.board(YOU, ANTHEM);
    table.state.object_mut(bears).counters.push(engine::state::CounterStack {
        kind: carddsl::amount::CounterKind::PlusOnePlusOne,
        count: 2,
    });

    assert_eq!(table.pt(bears), (5, 5), "2/2, +1/+1 from the anthem, +2/+2 in counters");
}

// --- the layers MTG-21 added -------------------------------------------------

#[test]
fn layer_four_adds_a_type_and_the_rules_read_it() {
    use carddsl::card::CardType;
    use carddsl::duration::Duration;
    use carddsl::effect::{AddType, Effect};

    let mut table = Table::new();
    let key = table.define(crate::support::test_instant(
        "test:living-stone",
        vec![crate::support::target_object(CardType::Artifact)],
        vec![Effect::AddType(AddType {
            target: crate::support::target(0),
            types: vec![CardType::Creature],
            subtypes: Vec::new(),
            duration: Duration::EndOfTurn,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let blade = table.board(YOU, "fixture:bronze-blade");

    table.cast(spell).target(blade).resolve();

    let it = engine::characteristics(&table.cards, &table.state, blade).expect("a fixture");
    assert!(it.types.contains(&CardType::Creature), "613.1d: it is one now");
    assert!(it.types.contains(&CardType::Artifact), "and still what it was");
}

#[test]
fn layer_seven_a_is_read_before_anything_adds_to_it() {
    use carddsl::amount::{Amount, CountAmount};
    use carddsl::card::CardType;
    use carddsl::selector::PlayerSelector;
    use carddsl::static_effect::{Cda, StaticEffect};

    let mut table = Table::new();
    let key = table.define(crate::support::test_creature(
        "test:tribal-totem",
        0,
        0,
        vec![crate::support::statically(StaticEffect::Cda(Cda {
            affects: crate::support::affects_self(),
            power: Some(Amount::Count(CountAmount {
                of: carddsl::selector::ObjectSelector {
                    controller: Some(PlayerSelector::You),
                    types: vec![CardType::Creature],
                    ..crate::support::selector()
                },
            })),
            toughness: None,
        }))],
    ));
    let totem = table.board(YOU, &key);

    assert_eq!(table.pt(totem), (1, 0), "604.3: it counts itself");
    table.board(YOU, BEARS);
    assert_eq!(table.pt(totem), (2, 0), "and the bear");
    table.board(YOU, ANTHEM);
    assert_eq!(table.pt(totem), (3, 1), "then the anthem adds to whatever 7a said");
}

#[test]
fn setting_power_happens_before_adding_to_it() {
    use carddsl::card::CardType;
    use carddsl::duration::Duration;
    use carddsl::effect::{Effect, SetPt};

    let mut table = Table::new();
    let key = table.define(crate::support::test_instant(
        "test:humbling-word",
        vec![crate::support::target_object(CardType::Creature)],
        vec![Effect::SetPt(SetPt {
            target: crate::support::target(0),
            power: crate::support::amount(1),
            toughness: crate::support::amount(1),
            duration: Duration::EndOfTurn,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let bears = table.board(YOU, BEARS);
    table.board(YOU, ANTHEM);

    assert_eq!(table.pt(bears), (3, 3), "the anthem alone");
    table.cast(spell).target(bears).resolve();

    assert_eq!(table.pt(bears), (2, 2), "613.4: 7b sets it to 1/1, then 7c adds the anthem");
}

#[test]
fn losing_every_ability_takes_the_keywords_with_it() {
    use carddsl::card::CardType;
    use carddsl::duration::Duration;
    use carddsl::effect::{Effect, LoseAllAbilities};
    use carddsl::keyword::Keyword;

    let mut table = Table::new();
    let key = table.define(crate::support::test_instant(
        "test:silence-the-sky",
        vec![crate::support::target_object(CardType::Creature)],
        vec![Effect::LoseAllAbilities(LoseAllAbilities {
            target: crate::support::target(0),
            duration: Duration::EndOfTurn,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let crow = table.board(THEM, CROW);
    table.lands(YOU, MOUNTAIN, 1);

    let before = engine::characteristics(&table.cards, &table.state, crow).expect("a fixture");
    assert!(before.has(&Keyword::Flying));
    table.cast(spell).target(crow).resolve();

    let after = engine::characteristics(&table.cards, &table.state, crow).expect("a fixture");
    assert!(!after.has(&Keyword::Flying), "613.1f: layer 6 can take them all away");
}

#[test]
fn gaining_control_moves_a_creature_to_the_other_side() {
    use carddsl::card::CardType;
    use carddsl::duration::Duration;
    use carddsl::effect::{Effect, GainControl};
    use carddsl::selector::Ref;

    let mut table = Table::new();
    let key = table.define(crate::support::test_instant(
        "test:borrowed-blade",
        vec![crate::support::target_object(CardType::Creature)],
        vec![Effect::GainControl(GainControl {
            target: crate::support::target(0),
            controller: Ref::Controller,
            duration: Duration::Permanent,
        })],
    ));
    let spell = table.hand(YOU, &key);
    let bears = table.board(THEM, BEARS);

    assert_eq!(engine::layers::controller_of(&table.state, bears), THEM);
    table.cast(spell).target(bears).resolve();

    assert_eq!(
        engine::layers::controller_of(&table.state, bears),
        YOU,
        "613.1c: layer 2, and the object's own field never moved"
    );
    assert_eq!(table.state.object(bears).controller, THEM, "which is exactly the point");
}
