//! CR 614 and CR 616: the events that never happen.

use carddsl::ability::{Ability, ReplaceWith, ReplacementAbility, ReplacementEffects};
use carddsl::amount::CounterKind;
use carddsl::card::CardType;
use carddsl::duration::Duration;
use carddsl::effect::{Effect, PlayerAmount, PreventDamage};
use carddsl::selector::{PlayerSelector, Ref};
use carddsl::static_effect::{EntersWithCounters, PlayerRule, Restriction, StaticEffect};
use carddsl::trigger::{ObjectEvent, PlayerAmountEvent, ReplacementEvent};
use engine::state::Zone;

use crate::support::{
    THEM, Table, YOU, affects_self, amount, statically, target, target_creature, test_creature,
    test_instant,
};

const BEARS: &str = "fixture:grizzly-bears";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

#[test]
fn a_permanent_whose_static_says_so_enters_tapped() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:weary-sentry",
        2,
        2,
        vec![statically(StaticEffect::EntersTapped(Restriction { affects: affects_self() }))],
    ));
    let spell = table.hand(YOU, &key);

    table.cast(spell).resolve();

    let sentry = table.state.zones.battlefield.iter().copied().find(|id| {
        table.state.object(*id).card == key && table.state.object(*id).zone == Zone::Battlefield
    });
    let sentry = sentry.expect("it arrived");
    assert!(
        table.state.object(sentry).tapped,
        "614.1c: it entered tapped, it did not become tapped"
    );
}

#[test]
fn a_permanent_enters_with_the_counters_a_static_gives_it() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:budding-sapling",
        1,
        1,
        vec![statically(StaticEffect::EntersWithCounters(EntersWithCounters {
            affects: affects_self(),
            counter: CounterKind::PlusOnePlusOne,
            amount: amount(2),
        }))],
    ));
    let spell = table.hand(YOU, &key);

    table.cast(spell).resolve();

    let sapling = table
        .state
        .zones
        .battlefield
        .iter()
        .copied()
        .find(|id| table.state.object(*id).card == key)
        .expect("it arrived");
    assert_eq!(table.state.object(sapling).counters(CounterKind::PlusOnePlusOne), 2);
    assert_eq!(table.pt(sapling), (3, 3), "and layer 7d reads them");
}

#[test]
fn a_shield_prevents_what_it_can_and_then_it_is_over() {
    let mut table = Table::new();
    let key = table.define(test_instant(
        "test:small-shield",
        vec![target_creature()],
        vec![Effect::PreventDamage(PreventDamage {
            target: target(0),
            amount: Some(amount(2)),
            duration: Duration::EndOfTurn,
        })],
    ));
    let shield = table.hand(YOU, &key);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(YOU, BEARS);

    table.cast(shield).target(bears).resolve();
    table.cast(strike).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "615: two of the three were prevented");
    assert_eq!(table.state.object(bears).damage, 1, "and the shield had no more to give");
}

#[test]
fn a_replacement_that_prevents_a_draw_leaves_the_hand_empty() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:hollow-scribe",
        1,
        1,
        vec![Ability::Replacement(ReplacementAbility {
            text: String::new(),
            event: ReplacementEvent::WouldDraw(PlayerAmountEvent { player: PlayerSelector::You }),
            condition: None,
            replace_with: ReplaceWith::Prevent,
        })],
    ));
    table.board(YOU, &key);
    let before = table.state.player(YOU).hand.len();

    // The draw step is the next draw anybody takes.
    table.next_turn();
    table.next_turn();

    assert_eq!(table.state.player(YOU).hand.len(), before, "614: the draw never happened");
    assert!(
        table.state.player(THEM).hand.len() > before,
        "and the other player, who this does not watch, drew as normal"
    );
}

#[test]
fn a_replacement_that_says_instead_puts_its_own_effects_in_the_way() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:sheltering-oak",
        2,
        2,
        vec![Ability::Replacement(ReplacementAbility {
            text: String::new(),
            event: ReplacementEvent::WouldDie(ObjectEvent {
                object: carddsl::selector::ObjectSelector {
                    controller: Some(PlayerSelector::You),
                    types: vec![CardType::Creature],
                    ..crate::support::selector()
                },
            }),
            condition: None,
            replace_with: ReplaceWith::Effects(ReplacementEffects {
                effects: vec![Effect::Exile(carddsl::effect::Exile {
                    target: Ref::Triggered(carddsl::selector::TriggeredRef {
                        var: carddsl::trigger::TRIGGERED_OBJECT.to_owned(),
                    }),
                    until: None,
                })],
            }),
        })],
    ));
    table.board(YOU, &key);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    let bears = table.board(YOU, BEARS);

    table.cast(strike).target(bears).resolve();

    assert_eq!(table.zone(bears), Some(Zone::Exile), "614: exiled instead of dying");
}

#[test]
fn a_player_who_cannot_gain_life_does_not() {
    let mut table = Table::new();
    let key = table.define(test_creature(
        "test:sealed-well",
        1,
        1,
        vec![statically(StaticEffect::CantGainLife(PlayerRule {
            players: PlayerSelector::EachPlayer,
        }))],
    ));
    table.board(THEM, &key);
    let gain = table.define(test_instant(
        "test:small-mercy",
        Vec::new(),
        vec![Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(3) })],
    ));
    let spell = table.hand(YOU, &gain);

    table.cast(spell).resolve();

    assert_eq!(table.state.player(YOU).life, 20, "the gain was replaced by nothing at all");
}

/// "Deal 3 damage to target creature. If that creature would die this turn,
/// exile it instead."
fn dragonfire(table: &mut Table, key: &str) -> engine::state::ObjectId {
    use carddsl::effect::Exile;
    let it = Ref::Triggered(carddsl::selector::TriggeredRef { var: "object".to_owned() });
    die_instead(table, key, vec![Effect::Exile(Exile { target: it, until: None })])
}

/// "Deal 3 damage to target creature. If that creature would die this turn,
/// <instead> instead."
fn die_instead(table: &mut Table, key: &str, instead: Vec<Effect>) -> engine::state::ObjectId {
    use carddsl::ability::{ReplaceWith, ReplacementEffects};
    use carddsl::effect::{CreateReplacement, DealDamage, Effect};
    use carddsl::selector::ObjectSelector;
    use carddsl::trigger::{ObjectEvent, ReplacementEvent};
    let card = crate::support::test_instant(
        key,
        vec![crate::support::target_creature()],
        vec![
            Effect::DealDamage(DealDamage {
                source: None,
                target: crate::support::target(0),
                amount: crate::support::amount(3),
            }),
            Effect::CreateReplacement(CreateReplacement {
                target: crate::support::target(0),
                event: ReplacementEvent::WouldDie(ObjectEvent {
                    object: ObjectSelector::default(),
                }),
                replace_with: ReplaceWith::Effects(ReplacementEffects { effects: instead }),
                duration: carddsl::duration::Duration::ThisTurn,
            }),
        ],
    );
    let key = table.define(card);
    table.hand(crate::support::YOU, &key)
}

#[test]
fn a_replacement_a_spell_creates_exiles_what_would_die() {
    // CR 614.1: the replacement is in place before state-based actions see
    // the lethal damage.
    let mut table = Table::new();
    let spell = dragonfire(&mut table, "test:dragonfire");
    let bears = table.board(crate::support::THEM, "fixture:grizzly-bears");
    table.cast(spell).target(bears).resolve();
    assert_eq!(table.zone(bears), Some(engine::state::Zone::Exile));
    assert!(!table.saw(|it| matches!(it, engine::events::GameEvent::Died { .. })));
}

#[test]
fn an_instead_program_runs_once_for_the_one_death_it_replaces() {
    // CR 704.3 and 614.1: the replaced death is one event, so its program runs
    // once — state-based actions wait for it rather than destroying the
    // creature again on every pass while it is still on the battlefield.
    use carddsl::effect::ReturnToHand;
    let it = Ref::Triggered(carddsl::selector::TriggeredRef { var: "object".to_owned() });
    let mut table = Table::new();
    let spell = die_instead(
        &mut table,
        "test:return-instead",
        vec![
            Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(1) }),
            Effect::ReturnToHand(ReturnToHand { target: it }),
        ],
    );
    let bears = table.board(THEM, BEARS);
    table.cast(spell).target(bears).resolve();
    assert_eq!(table.zone(bears), Some(Zone::Hand));
    assert_eq!(table.state.player(YOU).life, 21, "one death, one program");
    assert!(!table.saw(|it| matches!(it, engine::events::GameEvent::Died { .. })));
}

#[test]
fn a_created_replacement_lasts_the_turn_and_no_longer() {
    let mut table = Table::new();
    let spell = dragonfire(&mut table, "test:dragonfire");
    let wall = table.board(crate::support::THEM, "fixture:barricade-wall");
    table.cast(spell).target(wall).resolve();
    assert_eq!(table.state.effects.len(), 1, "it watches the wall for the rest of the turn");
    table.next_turn();
    assert!(table.state.effects.is_empty(), "CR 514.2: gone in the cleanup step");
}

/// "Prevent all combat damage that would be dealt to and dealt by this
/// creature."
fn fog_bank(table: &mut Table) -> engine::state::ObjectId {
    use carddsl::trigger::DamageEvent;
    let this = carddsl::selector::ObjectSelector { this: Some(true), ..crate::support::selector() };
    let prevent = |event| {
        Ability::Replacement(ReplacementAbility {
            text: String::new(),
            event,
            condition: None,
            replace_with: ReplaceWith::Prevent,
        })
    };
    let key = table.define(test_creature(
        "test:fog-bank",
        3,
        2,
        vec![
            prevent(ReplacementEvent::WouldBeDealtDamage(DamageEvent {
                object: this.clone(),
                combat_only: true,
                noncombat: false,
                to_player: None,
            })),
            prevent(ReplacementEvent::WouldDealDamage(DamageEvent {
                object: this,
                combat_only: true,
                noncombat: false,
                to_player: None,
            })),
        ],
    ));
    table.board(YOU, &key)
}

#[test]
fn damage_a_creature_would_deal_can_be_prevented_at_its_source() {
    // CR 615: the replacement watches the source, whatever it hits.
    let mut table = Table::new();
    let fog = fog_bank(&mut table);
    table.attack(&[(fog, THEM)]).through_combat();
    assert_eq!(table.state.player(THEM).life, 20, "unblocked, and still no damage");

    let mut table = Table::new();
    let fog = fog_bank(&mut table);
    let bears = table.board(THEM, BEARS);
    table.attack(&[(fog, THEM)]).block(&[(bears, fog)]).through_combat();
    assert_eq!(table.zone(bears), Some(Zone::Battlefield), "the blocker took none");
    assert_eq!(table.zone(fog), Some(Zone::Battlefield), "and neither did the fog bank");
}

#[test]
fn a_combat_only_source_replacement_lets_other_damage_through() {
    let mut table = Table::new();
    let fog = fog_bank(&mut table);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);
    table.cast(strike).target(fog).resolve();
    assert_eq!(table.zone(fog), Some(Zone::Graveyard), "a spell's damage is not combat damage");
}
