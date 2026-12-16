//! Who and what an ability points at.
//!
//! Three different questions, so three types:
//!
//! - [`Ref`] names *one* thing the engine can already identify — the source, its
//!   controller, the second target, the creature this Aura is attached to.
//! - [`ObjectSelector`] describes a *set* by its characteristics ("creatures you
//!   control", "tapped artifacts"). Every field is optional and all of them must
//!   hold, so an empty selector matches every object.
//! - [`TargetSpec`] says what a player is asked to choose when the spell or
//!   ability goes on the stack. Its position in the ability's `targets` list is
//!   what [`Ref::Target`] indexes.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Comparison, CounterKind};
use crate::card::{CardType, Color, Supertype};
use crate::keyword::Keyword;

/// One thing an ability points at.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Ref {
    /// The object this ability is printed on.
    ///
    /// Spelled `self` on the wire; `Self` is a reserved word in Rust, so the
    /// variant is `This` and serde renames it.
    #[serde(rename = "self")]
    This,
    /// The source's card where it went when it left the battlefield: "return
    /// this card to its owner's hand" on a leaves-the-battlefield or dies
    /// trigger, which `self` cannot say because the card is a new object there
    /// (CR 400.7). Names nothing once the card has moved again.
    FollowSource,
    /// The player who controls the source.
    Controller,
    /// The single opponent of the source's controller (this is a two-player game).
    Opponent,
    /// Every player, in turn order.
    EachPlayer,
    /// Every opponent, in turn order.
    EachOpponent,
    /// A choice the player made when casting or activating.
    Target(TargetRef),
    /// The controller of a chosen target.
    TargetController(TargetRef),
    /// A value captured when the ability triggered.
    Triggered(TriggeredRef),
    /// The permanent this Aura is attached to.
    Enchanted,
    /// The creature this Equipment is attached to.
    Equipped,
    /// Something bound earlier in the same ability by a binding effect.
    Var(VarRef),
    /// The player an attacking creature is attacking: "the player or
    /// planeswalker that creature is attacking" (CR 506.3). Names nothing once
    /// that creature is not attacking.
    DefenderOf(DefenderOfRef),
}

/// The defender of an attacking creature.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DefenderOfRef {
    /// The attacking creature, usually `{"kind": "triggered", "var": "object"}`.
    pub object: Box<Ref>,
}

/// A position in the ability's `targets` list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TargetRef {
    /// Zero-based index into the ability's `targets`; validation checks it exists.
    pub index: u32,
}

/// A value the trigger captured, named by the trigger that captured it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TriggeredRef {
    /// The name the trigger gave it, such as `"source"` or `"attacker"`.
    pub var: String,
}

/// Something bound earlier in the same ability.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VarRef {
    /// The name the binding effect gave it.
    pub name: String,
}

/// Which players something applies to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PlayerSelector {
    /// The controller of the source.
    You,
    /// The controller's opponent.
    Opponent,
    /// Every player.
    EachPlayer,
    /// Every opponent.
    EachOpponent,
    /// The player chosen as a target.
    Target(TargetRef),
}

/// A set of objects, described by what is true of them.
///
/// Every field is optional and all of them must hold, so `{}` matches every
/// object in the game and each field you add narrows it. That is what keeps the
/// vocabulary finite: "creatures you control", "tapped artifacts" and "other
/// Goblins" are all the same shape with different fields filled in.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ObjectSelector {
    /// Where the object is. Defaults to the battlefield when the engine needs one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<Zone>,
    /// Who controls it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller: Option<PlayerSelector>,
    /// Card types it must all have.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub types: Vec<CardType>,
    /// Subtypes it must all have, spelled as Scryfall spells them ("Goblin").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub subtypes: Vec<String>,
    /// Colors it must all be.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub colors: Vec<Color>,
    /// Keywords it must all have.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<Keyword>,
    /// Card types it must have none of: the "non" in "nonland permanent" and
    /// "noncreature spell".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluding_types: Vec<CardType>,
    /// Subtypes it must have none of, as Scryfall spells them: "non-Bear".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluding_subtypes: Vec<String>,
    /// Keywords it must have none of: "creature without flying".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub excluding_keywords: Vec<Keyword>,
    /// Supertypes it must all have: `basic` for "basic land card".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub supertypes: Vec<Supertype>,
    /// Alternatives, at least one of which it must also match: "creature or
    /// planeswalker" is two entries, one per type. Every other field still
    /// holds as well, so what the alternatives share is said once, outside
    /// them. An alternative never names a `zone`; it is looked for where the
    /// selector around it looks.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub any_of: Vec<ObjectSelector>,
    /// Whether it is tapped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tapped: Option<bool>,
    /// Whether it is a token.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<bool>,
    /// Whether it is attacking.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attacking: Option<bool>,
    /// `true` excludes the source itself — the "other" in "other creatures you control".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub other: Option<bool>,
    /// `true` matches only the source itself — the "this creature" in "when this
    /// creature enters", "whenever this creature attacks" or "when this creature
    /// dies". The mirror of `other`; never both on one selector, and never on a
    /// spell, which has no permanent to be.
    //
    // Spelled `self` on the wire; `self` is a reserved word in Rust, so the
    // field is `this` and serde renames it, as `Ref::This` does. A plain
    // comment rather than a doc comment, so the note stays out of the schema
    // and the compiler's prompt.
    #[serde(rename = "self", default, skip_serializing_if = "Option::is_none")]
    pub this: Option<bool>,
    /// A comparison its power must satisfy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<Comparison>,
    /// A comparison its toughness must satisfy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub toughness: Option<Comparison>,
    /// A comparison its mana value must satisfy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mana_value: Option<Comparison>,
    /// A kind of counter it must have at least one of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub with_counters: Option<CounterKind>,
    /// The exact card name it must have.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub named: Option<String>,
    /// Whether it came under its controller's control this turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entered_this_turn: Option<bool>,
    /// Whether it was put into the graveyard it is in this turn: "creature
    /// card from a graveyard that was put there this turn". Only ever true of a
    /// card in a graveyard.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub put_into_graveyard_this_turn: Option<bool>,
    /// Something it must be attached to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attached_to: Option<Ref>,
    /// The one object it must be: `{"kind": "equipped"}` for "equipped
    /// creature", `{"kind": "enchanted"}` for "enchanted creature". Only those two
    /// and `self` are allowed, because a selector is read with no choices made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is: Option<Ref>,
}

/// The zones of a game of Magic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Zone {
    /// The battlefield.
    Battlefield,
    /// A player's hand.
    Hand,
    /// A player's graveyard.
    Graveyard,
    /// A player's library.
    Library,
    /// The shared exile zone.
    Exile,
    /// The stack.
    Stack,
}

/// One choice a player makes when putting a spell or ability on the stack.
///
/// The order of these in an ability's `targets` is the order the player is asked
/// in, and it is the index [`Ref::Target`] uses; an ability that needs two
/// choices lists two of them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TargetSpec {
    /// Choose an object matching a selector.
    Object(ObjectTarget),
    /// Choose a player.
    Player(PlayerTarget),
    /// "Any target": a creature, a player, a planeswalker or a battle.
    Any,
}

/// Choose an object matching a selector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ObjectTarget {
    /// What the chosen object has to be.
    pub selector: ObjectSelector,
    /// "Up to N target …": the player chooses between none and this many
    /// different objects, and `{"kind": "target", "index": i}` then names all
    /// of them — an effect on it happens to each. Absent means exactly one.
    /// A slot with nothing to choose never stops the spell being cast, and one
    /// left empty is not a target the spell can lose (CR 115.3, 608.2b).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub up_to: Option<std::num::NonZeroU32>,
}

impl ObjectTarget {
    /// The fewest and most objects this slot is filled with.
    #[must_use]
    pub fn counts(&self) -> (u32, u32) {
        self.up_to.map_or((1, 1), |most| (0, most.get()))
    }
}

impl TargetSpec {
    /// The fewest and most things this slot is filled with: one and one,
    /// except for an "up to" object slot.
    #[must_use]
    pub fn counts(&self) -> (u32, u32) {
        match self {
            Self::Object(it) => it.counts(),
            Self::Player(_) | Self::Any => (1, 1),
        }
    }
}

/// Choose a player.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayerTarget {
    /// Which players are legal choices.
    pub who: PlayerSelector,
}

/// What a static ability applies to.
///
/// A static ability is the one place where "one object" and "every object like
/// this" are equally common — Pacifism stops the creature it enchants, an anthem
/// pumps a whole team — so it takes either.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Affected {
    /// One object the engine can already name.
    Object(AffectedObject),
    /// Every object matching a selector.
    Matching(AffectedMatching),
}

/// One object the engine can already name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AffectedObject {
    /// The object in question.
    pub object: Ref,
}

/// Every object matching a selector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AffectedMatching {
    /// What the affected objects have to be.
    pub selector: ObjectSelector,
}
