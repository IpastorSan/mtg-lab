//! CR 510.2 and 603.2: triggers that watch damage — combat or not, to a player
//! or not — and the words that name one creature from an Aura or Equipment.

use carddsl::amount::{Amount, TriggeredAmount};
use carddsl::card::{CardDef, CardType};
use carddsl::effect::{DealDamage, Effect, PlayerAmount};
use carddsl::selector::{DefenderOfRef, ObjectSelector, PlayerSelector, Ref, TriggeredRef};
use carddsl::trigger::{DamageEvent, ObjectEvent, TriggerEvent};
use engine::state::{ObjectId, Zone};

use crate::support::{
    THEM, Table, YOU, amount, selector, target, test_card, test_creature, test_instant, triggered,
};

const BEARS: &str = "fixture:grizzly-bears";
const MOUNTAIN: &str = "fixture:mountain";
const STRIKE: &str = "fixture:lightning-strike";

/// "You gain 1 life", the effect most of these triggers share.
fn gain_one() -> Vec<Effect> {
    vec![Effect::GainLife(PlayerAmount { player: Ref::Controller, amount: amount(1) })]
}

fn damage(object: ObjectSelector) -> DamageEvent {
    DamageEvent { object, combat_only: false, noncombat: false, to_player: None }
}

fn this() -> ObjectSelector {
    ObjectSelector { this: Some(true), ..selector() }
}

/// Attach one permanent to another, as resolving an Aura or equipping would.
fn attach(table: &mut Table, attachment: ObjectId, host: ObjectId) {
    table.with_state(|state| {
        let host = state.object(host).reference();
        state.object_mut(attachment).attached_to = Some(host);
    });
}

fn attachment(key: &str, subtype: &str, abilities: Vec<carddsl::ability::Ability>) -> CardDef {
    let mut card = test_card(key, subtype, vec![CardType::Artifact], abilities);
    if subtype == "Aura" {
        card.printed.types = vec![CardType::Enchantment];
    }
    card.printed.subtypes = vec![subtype.to_owned()];
    card
}

/// Eager Trufflesnout: "Whenever this creature deals combat damage to a player …"
fn snout(table: &mut Table) -> ObjectId {
    let key = table.define(test_creature(
        "test:snout",
        2,
        2,
        vec![triggered(
            TriggerEvent::DealsDamage(DamageEvent {
                combat_only: true,
                to_player: Some(PlayerSelector::EachPlayer),
                ..damage(this())
            }),
            gain_one(),
        )],
    ));
    table.board(YOU, &key)
}

#[test]
fn combat_damage_to_a_player_triggers_and_blocked_damage_does_not() {
    let mut table = Table::new();
    let attacker = snout(&mut table);
    table.attack(&[(attacker, THEM)]).through_combat();
    assert_eq!(table.state.player(THEM).life, 18);
    assert_eq!(table.state.player(YOU).life, 21, "two combat damage to a player: one trigger");

    let mut table = Table::new();
    let snout = snout(&mut table);
    let wall = table.board(THEM, BEARS);
    table.attack(&[(snout, THEM)]).block(&[(wall, snout)]).through_combat();
    assert_eq!(table.state.player(YOU).life, 20, "combat damage to a creature is not to a player");
}

#[test]
fn noncombat_damage_to_an_opponent_counts_a_burn_spell_and_not_an_attack() {
    let mut table = Table::new();
    // Niv-Mizzet: "Whenever a source you control deals noncombat damage to an
    // opponent, you draw that many cards" — here, gain that much life.
    let key = table.define(test_creature(
        "test:wizard",
        1,
        1,
        vec![triggered(
            TriggerEvent::DealsDamage(DamageEvent {
                noncombat: true,
                to_player: Some(PlayerSelector::Opponent),
                ..damage(ObjectSelector { controller: Some(PlayerSelector::You), ..selector() })
            }),
            vec![Effect::GainLife(PlayerAmount {
                player: Ref::Controller,
                amount: Amount::Triggered(TriggeredAmount { var: "amount".to_owned() }),
            })],
        )],
    ));
    let wizard = table.board(YOU, &key);
    let strike = table.hand(YOU, STRIKE);
    table.lands(YOU, MOUNTAIN, 2);

    // A spell deals its damage from the stack, and it is still "a source you control".
    table.cast(strike).target_player(THEM).resolve();
    assert_eq!(table.state.player(YOU).life, 23, "three noncombat damage to the opponent");

    table.attack(&[(wizard, THEM)]).through_combat();
    assert_eq!(table.state.player(THEM).life, 16);
    assert_eq!(table.state.player(YOU).life, 23, "CR 510.2: combat damage does not count");
}

#[test]
fn equipped_creature_is_the_one_the_equipment_is_attached_to() {
    let mut table = Table::new();
    // Goldvein Pick: "Whenever equipped creature deals combat damage to a player …"
    let pick = table.define(attachment(
        "test:pick",
        "Equipment",
        vec![triggered(
            TriggerEvent::DealsDamage(DamageEvent {
                combat_only: true,
                to_player: Some(PlayerSelector::EachPlayer),
                ..damage(ObjectSelector { is: Some(Ref::Equipped), ..selector() })
            }),
            gain_one(),
        )],
    ));
    let pick = table.board(YOU, &pick);
    let carrier = table.board(YOU, BEARS);
    let other = table.board(YOU, BEARS);
    attach(&mut table, pick, carrier);

    table.attack(&[(carrier, THEM), (other, THEM)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 16);
    assert_eq!(table.state.player(YOU).life, 21, "only the equipped one's damage triggers");
}

#[test]
fn the_defender_of_an_attacker_is_the_player_it_attacks() {
    let mut table = Table::new();
    // Raid Bombardment: "Whenever a creature you control attacks, this deals 1
    // damage to the player that creature is attacking."
    let key = table.define(test_card(
        "test:raid",
        "Enchantment",
        vec![CardType::Enchantment],
        vec![triggered(
            TriggerEvent::Attacks(ObjectEvent {
                object: ObjectSelector { controller: Some(PlayerSelector::You), ..selector() },
            }),
            vec![Effect::DealDamage(DealDamage {
                source: None,
                target: Ref::DefenderOf(DefenderOfRef {
                    object: Box::new(Ref::Triggered(TriggeredRef { var: "object".to_owned() })),
                }),
                amount: amount(1),
            })],
        )],
    ));
    table.board(YOU, &key);
    let bears = table.board(YOU, BEARS);

    table.attack(&[(bears, THEM)]).through_combat();

    assert_eq!(table.state.player(THEM).life, 17, "1 from the trigger, 2 from the bears");
    assert_eq!(table.state.player(YOU).life, 20);
}

#[test]
fn an_aura_sees_the_creature_it_enchanted_die() {
    let mut table = Table::new();
    // Angelic Destiny: "When enchanted creature dies, …"
    let key = table.define(attachment(
        "test:destiny",
        "Aura",
        vec![triggered(
            TriggerEvent::Dies(ObjectEvent {
                object: ObjectSelector { is: Some(Ref::Enchanted), ..selector() },
            }),
            gain_one(),
        )],
    ));
    let destiny = table.board(YOU, &key);
    let host = table.board(YOU, BEARS);
    let bystander = table.board(YOU, BEARS);
    attach(&mut table, destiny, host);
    let kill = table.define(test_instant(
        "test:kill",
        vec![crate::support::target_creature()],
        vec![Effect::Destroy(carddsl::effect::Destroy { target: target(0) })],
    ));
    let first = table.hand(YOU, &kill);
    let second = table.hand(YOU, &kill);

    // CR 603.10a: the bystander dying is not the enchanted creature dying.
    table.cast(first).target(bystander).resolve();
    assert_eq!(table.zone(destiny), Some(Zone::Battlefield));
    assert_eq!(table.state.player(YOU).life, 20);

    table.cast(second).target(host).resolve();
    assert_eq!(table.zone(host), Some(Zone::Graveyard));
    assert_eq!(
        table.zone(destiny),
        Some(Zone::Graveyard),
        "CR 704.5m: an Aura with nothing to enchant"
    );
    assert_eq!(
        table.state.player(YOU).life,
        21,
        "CR 603.10a: it triggered on the board the creature left, still attached there"
    );
}

#[test]
fn an_aura_returns_its_own_card_from_the_graveyard() {
    // Angelic Destiny: "When enchanted creature dies, return this card to its
    // owner's hand." The aura is in the graveyard by the time the trigger
    // resolves, a new object there (CR 400.7), which followSource still names.
    let mut table = Table::new();
    let key = table.define(attachment(
        "test:destiny",
        "Aura",
        vec![triggered(
            TriggerEvent::Dies(ObjectEvent {
                object: ObjectSelector { is: Some(Ref::Enchanted), ..selector() },
            }),
            vec![Effect::ReturnToHand(carddsl::effect::ReturnToHand { target: Ref::FollowSource })],
        )],
    ));
    let destiny = table.board(YOU, &key);
    let host = table.board(YOU, BEARS);
    attach(&mut table, destiny, host);
    let kill = table.define(test_instant(
        "test:kill",
        vec![crate::support::target_creature()],
        vec![Effect::Destroy(carddsl::effect::Destroy { target: target(0) })],
    ));
    let kill = table.hand(YOU, &kill);

    table.cast(kill).target(host).resolve();
    assert_eq!(table.zone(host), Some(Zone::Graveyard));
    assert_eq!(table.zone(destiny), Some(Zone::Hand), "back from the graveyard");
}
