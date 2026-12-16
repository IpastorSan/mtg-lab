//! The keywords the engine owns, and the abilities it writes out for them.
//!
//! Most keywords are flags: flying, trample, deathtouch and their neighbours are
//! read straight off [`crate::layers::Characteristics`] by the code that cares.
//! Two are not. **Equip** is an activated ability with a cost and a target, and
//! **ward** is a triggered ability that counters what targeted its permanent —
//! and neither is printed as one, because a card says the word and the rules say
//! the rest (CR 702.6, CR 702.21).
//!
//! So the engine writes them out. [`abilities_of`] is the card's printed
//! abilities *plus* the ones its keywords stand for, appended in printed order,
//! and every part of the engine that iterates a card's abilities goes through it
//! — casting, the trigger scan, the layers. Appending rather than interleaving
//! is what keeps the printed indices stable: `activate:17:1` means the same
//! ability whether or not the card also has equip.
//!
//! # Why a template and not a special case
//!
//! An equip written as a real `Activated` ability is a cost the cost code
//! already pays, a target the targeting code already offers, and an `attach`
//! effect the interpreter already runs. A ward written as a real `Triggered`
//! ability is queued, ordered and resolved by the same code as every other
//! trigger, so "ward triggers on the way to the stack and is countered unless
//! paid" is one arm of one `match` rather than a second path through targeting.
//! The alternative — a flag consulted in five places — is how a rules engine
//! grows corners that only one of the five knows about.
//!
//! # Prowess is the third
//!
//! Prowess is a keyword the engine expands into the trigger it stands for —
//! `spellCast` with `excludingTypes: [creature]`, pumping `self` `+1/+1` until
//! end of turn — exactly as ward is, so a card only has to say the word.

use carddsl::ability::{Ability, ActivatedAbility, TriggeredAbility};
use carddsl::amount::{Amount, ConstAmount};
use carddsl::card::{CardDef, CardType};
use carddsl::cost::Cost;
use carddsl::duration::Duration;
use carddsl::effect::{Attach, CounterSpell, Effect, PumpPt};
use carddsl::keyword::Keyword;
use carddsl::selector::{
    ObjectSelector, ObjectTarget, PlayerSelector, Ref, TargetSpec, TriggeredRef, Zone,
};
use carddsl::trigger::{SpellEvent, TRIGGERED_OBJECT, TargetedEvent, TriggerEvent};

use crate::decision::Timing;

/// Every ability a card has: the ones printed on it, then the ones its keywords
/// stand for.
///
/// Cloned rather than borrowed because half of the result does not exist in the
/// index — it is written here. A card carries a handful of abilities and this is
/// called per query, which is the same bargain [`crate::layers`] makes with the
/// characteristics it recomputes; see that module for when a cache would be
/// worth it.
#[must_use]
pub fn abilities_of(card: &CardDef) -> Vec<Ability> {
    let mut abilities = card.abilities.clone();
    for ability in &card.abilities {
        let Ability::Keyword(it) = ability else { continue };
        match &it.keyword {
            Keyword::Equip(equip) => abilities.push(equip_ability(&equip.cost)),
            Keyword::Ward(ward) => abilities.push(ward_trigger(&ward.cost)),
            Keyword::Prowess => abilities.push(prowess_trigger()),
            _ => {}
        }
    }
    abilities
}

/// When one of a card's abilities may be activated.
///
/// Equip is the only one that is not instant speed (CR 702.6b), and it is not
/// printed as an ability at all, so this is the one place that knows.
#[must_use]
pub fn timing_of(card: &CardDef, index: usize) -> Timing {
    if index < card.abilities.len() {
        return Timing::Instant;
    }
    match abilities_of(card).get(index) {
        Some(Ability::Activated(it)) if it.text.starts_with(EQUIP) => Timing::Sorcery,
        _ => Timing::Instant,
    }
}

/// The prefix the equip template writes, and the one [`timing_of`] reads back.
const EQUIP: &str = "Equip";

/// "Equip \[cost\]": pay it, attach this to a creature you control (CR 702.6).
fn equip_ability(cost: &[Cost]) -> Ability {
    Ability::Activated(ActivatedAbility {
        modal: None,
        text: format!("{EQUIP} (attach to target creature you control)"),
        costs: cost.to_vec(),
        targets: vec![TargetSpec::Object(ObjectTarget {
            up_to: None,
            selector: ObjectSelector {
                zone: Some(Zone::Battlefield),
                controller: Some(PlayerSelector::You),
                types: vec![CardType::Creature],
                ..ObjectSelector::default()
            },
        })],
        // No `attachment`, so the effect moves the source — which is the
        // Equipment whose keyword this is.
        effects: vec![Effect::Attach(Attach {
            attachment: None,
            to: Ref::Target(carddsl::selector::TargetRef { index: 0 }),
        })],
        is_mana_ability: false,
        limit: None,
        zones: Vec::new(),
    })
}

/// "Ward \[cost\]": counter what targeted this unless its controller pays
/// (CR 702.21).
///
/// A real trigger, so an opponent may still target the permanent and simply pay
/// for it — which is the rule. v0 refused the target outright instead, because
/// nothing could be paid on the way to the stack; that deviation is over, and
/// `docs/engine-design.md` records the change.
fn ward_trigger(cost: &[Cost]) -> Ability {
    Ability::Triggered(TriggeredAbility {
        modal: None,
        text: "Ward (counter it unless its controller pays)".to_owned(),
        on: TriggerEvent::BecomesTarget(TargetedEvent { by: PlayerSelector::Opponent }),
        condition: None,
        intervening_if: None,
        optional: false,
        first_time_each_turn: false,
        targets: Vec::new(),
        // `triggered.object` is what did the targeting, which is what ward
        // counters; its controller is who is asked to pay.
        effects: vec![Effect::Counter(CounterSpell {
            target: Ref::Triggered(TriggeredRef { var: TRIGGERED_OBJECT.to_owned() }),
            unless_pays: cost.to_vec(),
        })],
        zones: vec![Zone::Battlefield],
    })
}

/// Prowess: "whenever you cast a noncreature spell, this creature gets +1/+1
/// until end of turn" (CR 702.108a).
fn prowess_trigger() -> Ability {
    Ability::Triggered(TriggeredAbility {
        modal: None,
        text: "Prowess (+1/+1 until end of turn when you cast a noncreature spell)".to_owned(),
        on: TriggerEvent::SpellCast(SpellEvent {
            caster: PlayerSelector::You,
            spell: ObjectSelector::default(),
            excluding_types: vec![CardType::Creature],
        }),
        condition: None,
        intervening_if: None,
        optional: false,
        first_time_each_turn: false,
        targets: Vec::new(),
        effects: vec![Effect::PumpPt(PumpPt {
            target: Ref::This,
            power: one(),
            toughness: one(),
            duration: Duration::EndOfTurn,
        })],
        zones: vec![Zone::Battlefield],
    })
}

/// The +1 prowess gives.
const fn one() -> Amount {
    Amount::Const(ConstAmount { value: 1 })
}

#[cfg(test)]
mod tests {
    use carddsl::ability::{Ability, KeywordAbility};
    use carddsl::card::{CardDef, Meta, Printed, Support, SupportStatus};
    use carddsl::cost::{Cost, ManaCost};
    use carddsl::keyword::{Equip, Keyword, Ward};

    use super::{abilities_of, timing_of};
    use crate::decision::Timing;

    fn card(keywords: Vec<Keyword>) -> CardDef {
        CardDef {
            key: "fixture:test".to_owned(),
            name: "Test".to_owned(),
            printed: Printed {
                mana_cost: None,
                mana_value: 0,
                type_line: "Artifact".to_owned(),
                supertypes: Vec::new(),
                types: vec![carddsl::card::CardType::Artifact],
                subtypes: Vec::new(),
                colors: Vec::new(),
                power: None,
                toughness: None,
                loyalty: None,
                oracle_text: String::new(),
            },
            abilities: keywords
                .into_iter()
                .map(|keyword| Ability::Keyword(KeywordAbility { text: String::new(), keyword }))
                .collect(),
            support: Support { status: SupportStatus::Supported, reasons: Vec::new() },
            meta: Meta {
                compiler_version: "test".to_owned(),
                schema_version: carddsl::SCHEMA_VERSION,
                source_hash: String::new(),
                model: None,
            },
        }
    }

    fn mana(symbols: &str) -> Vec<Cost> {
        vec![Cost::Mana(ManaCost { mana: symbols.to_owned() })]
    }

    #[test]
    fn a_card_with_no_keyword_template_is_left_alone() {
        let card = card(vec![Keyword::Flying]);
        assert_eq!(abilities_of(&card), card.abilities);
    }

    #[test]
    fn equip_becomes_a_sorcery_speed_activated_ability_after_the_printed_ones() {
        let card = card(vec![Keyword::Flying, Keyword::Equip(Equip { cost: mana("{2}") })]);
        let abilities = abilities_of(&card);
        assert_eq!(abilities.len(), 3, "the two printed keywords, then the template");
        assert!(matches!(abilities[2], Ability::Activated(_)));
        assert_eq!(timing_of(&card, 2), Timing::Sorcery, "CR 702.6b");
        assert_eq!(timing_of(&card, 0), Timing::Instant, "and a printed ability is not");
    }

    #[test]
    fn ward_becomes_a_trigger_that_counters_what_targeted_it() {
        let card = card(vec![Keyword::Ward(Ward { cost: mana("{2}") })]);
        let abilities = abilities_of(&card);
        let Some(Ability::Triggered(trigger)) = abilities.get(1) else {
            panic!("ward writes a triggered ability");
        };
        assert_eq!(trigger.effects.len(), 1);
        assert!(matches!(trigger.effects[0], carddsl::effect::Effect::Counter(_)));
    }
}
