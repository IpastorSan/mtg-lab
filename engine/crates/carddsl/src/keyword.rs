//! Keyword abilities: the ones the engine implements itself.
//!
//! A keyword is not compiled into effects. The engine owns what "flying" means,
//! so a card only has to say the word — which is why keyword-only cards such as
//! Serra Angel never reach the LLM at all.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::cost::Cost;
use crate::selector::ObjectSelector;

/// A keyword ability the engine implements natively.
///
/// Most are flags combat and legality code reads. The ones with a struct carry a
/// parameter, which is the only reason this is a tagged enum rather than a
/// string.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Keyword {
    /// Can only be blocked by creatures with flying or reach.
    Flying,
    /// Can block creatures with flying.
    Reach,
    /// Can't be blocked except by two or more creatures.
    Menace,
    /// Can't attack.
    Defender,
    /// Attacking doesn't cause it to tap.
    Vigilance,
    /// Can attack and tap the turn it comes under your control.
    Haste,
    /// Assigns excess combat damage to the defending player.
    Trample,
    /// Deals combat damage in the first-strike step.
    FirstStrike,
    /// Deals combat damage in both damage steps.
    DoubleStrike,
    /// Any damage it deals to a creature is lethal.
    Deathtouch,
    /// Damage it deals also gains its controller that much life.
    Lifelink,
    /// Destruction doesn't destroy it.
    Indestructible,
    /// Can't be the target of spells or abilities opponents control.
    Hexproof,
    /// Can be cast any time you could cast an instant.
    Flash,
    /// What this Aura can be attached to.
    Enchant(Enchant),
    /// What it costs to attach this Equipment.
    Equip(Equip),
    /// An optional additional cost paid as the spell is cast.
    Kicker(Kicker),
    /// Taxes an opponent who targets this permanent.
    Ward(Ward),
    /// "Flashback {4}{R}{R}": it may be cast from its owner's graveyard for
    /// this cost instead of its mana cost, and is exiled whenever it would
    /// leave the stack (CR 702.34).
    Flashback(Flashback),
    /// "Hexproof from instants": it can't be the target of matching spells or
    /// abilities from matching sources an opponent controls (CR 702.11d).
    HexproofFrom(HexproofFrom),
    /// Whenever its controller casts a noncreature spell, it gets +1/+1 until
    /// end of turn (CR 702.108).
    Prowess,
    /// "Affinity for Cats": this spell costs {1} less for each permanent its
    /// caster controls that matches (CR 702.41).
    Affinity(Affinity),
}

/// What casting a card with flashback from the graveyard costs.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Flashback {
    /// The cost paid instead of the card's mana cost.
    pub cost: Vec<Cost>,
}

/// What a permanent with hexproof from something is hexproof from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HexproofFrom {
    /// The sources it is hexproof from, as cards: `{"types": ["instant"]}`,
    /// `{"colors": ["black"]}`. Never names a zone.
    pub selector: ObjectSelector,
}

/// What a spell with affinity counts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Affinity {
    /// The permanents counted, among those the caster controls, e.g.
    /// `{"subtypes": ["Cat"]}`.
    pub selector: ObjectSelector,
}

/// What an Aura can legally be attached to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Enchant {
    /// The permanents this Aura may enchant, e.g. "creature".
    pub selector: ObjectSelector,
}

/// What it costs to attach an Equipment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Equip {
    /// The activation cost, paid at sorcery speed.
    pub cost: Vec<Cost>,
}

/// An optional additional cost paid as the spell is cast.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Kicker {
    /// What kicking it costs; whether it was paid is readable as a condition.
    pub cost: Vec<Cost>,
}

/// What an opponent must pay for targeting this permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Ward {
    /// The tax; the targeting spell or ability is countered unless it is paid.
    pub cost: Vec<Cost>,
}
