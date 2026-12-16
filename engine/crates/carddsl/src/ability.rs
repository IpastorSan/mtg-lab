//! The seven shapes an ability can have.
//!
//! Everything a card does is one of these, and the interpreter matches on all
//! seven. v1 fills in every one of them: `triggered` and `replacement` were
//! placeholders in v0 carrying only their oracle text, and now carry the event
//! they watch and what they do about it. The `kind` values did not change when
//! they were filled in, which is why they were declared empty rather than left
//! out.
//!
//! **Declared here, interpreted in MTG-21.** The engine has no trigger scan and
//! no replacement pass yet, so a triggered ability loads and never fires. That
//! is what `data/cards/support.json` is for: what the DSL can *say*
//! (`mtg-engine schema --vocabulary`) and what the engine can *do* are two
//! lists, and the gap between them is tracked rather than guessed at.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::condition::Condition;
use crate::cost::Cost;
use crate::effect::Effect;
use crate::keyword::Keyword;
use crate::selector::{TargetSpec, Zone};
use crate::static_effect::StaticEffect;
use crate::trigger::{ReplacementEvent, TriggerEvent};

/// One ability of a card.
///
/// Every variant carries the oracle `text` it was compiled from. That is what
/// makes a mis-compiled card reviewable: the text and its translation sit next
/// to each other in the file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Ability {
    /// A keyword the engine implements itself.
    Keyword(KeywordAbility),
    /// What an instant or sorcery does when it resolves.
    Spell(SpellAbility),
    /// An ability a player can activate by paying its cost.
    Activated(ActivatedAbility),
    /// An ability that triggers on an event.
    Triggered(TriggeredAbility),
    /// A rule that applies while the source is where it applies from.
    Static(StaticAbility),
    /// An ability that replaces an event with another.
    Replacement(ReplacementAbility),
    /// "As an additional cost to cast this spell, …" on a permanent card, which
    /// has no `spell` ability to carry `additionalCosts` (CR 601.2f).
    CastingCost(CastingCostAbility),
    /// Text the compiler could not express in this DSL.
    Unsupported(UnsupportedAbility),
}

impl Ability {
    /// The choices this ability asks for, in the order it asks for them.
    ///
    /// Empty for the variants that cannot target, so callers — and the target
    /// index check in [`crate::validate`] — need no `match` of their own.
    #[must_use]
    pub fn targets(&self) -> &[TargetSpec] {
        match self {
            Self::Spell(ability) => &ability.targets,
            Self::Activated(ability) => &ability.targets,
            Self::Triggered(ability) => &ability.targets,
            Self::Keyword(_)
            | Self::Static(_)
            | Self::Replacement(_)
            | Self::CastingCost(_)
            | Self::Unsupported(_) => &[],
        }
    }

    /// The modes this ability offers, when it is modal (CR 700.2).
    ///
    /// `None` for the variants that cannot be modal and for the ones that are
    /// not, so a caller asks one question rather than matching on three.
    #[must_use]
    pub const fn modal(&self) -> Option<&Modal> {
        match self {
            Self::Spell(ability) => ability.modal.as_ref(),
            Self::Activated(ability) => ability.modal.as_ref(),
            Self::Triggered(ability) => ability.modal.as_ref(),
            Self::Keyword(_)
            | Self::Static(_)
            | Self::Replacement(_)
            | Self::CastingCost(_)
            | Self::Unsupported(_) => None,
        }
    }

    /// The oracle text this ability was compiled from.
    #[must_use]
    pub fn text(&self) -> &str {
        match self {
            Self::Keyword(ability) => &ability.text,
            Self::Spell(ability) => &ability.text,
            Self::Activated(ability) => &ability.text,
            Self::Triggered(ability) => &ability.text,
            Self::Static(ability) => &ability.text,
            Self::Replacement(ability) => &ability.text,
            Self::CastingCost(ability) => &ability.text,
            Self::Unsupported(ability) => &ability.text,
        }
    }
}

/// A keyword the engine implements itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KeywordAbility {
    /// The oracle line, e.g. `"Flying"`.
    pub text: String,
    /// The keyword, with its parameter where it has one.
    pub keyword: Keyword,
}

/// What an instant or sorcery does when it resolves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SpellAbility {
    /// The oracle text this was compiled from.
    pub text: String,
    /// The choices made as the spell is cast.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<TargetSpec>,
    /// Costs paid on top of the mana cost, such as "as an additional cost, discard a card".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub additional_costs: Vec<Cost>,
    /// What happens on resolution, in order; `[]` when `modal` says it instead.
    pub effects: Vec<Effect>,
    /// The modes, for a spell that says "choose one —". Its own `targets` and
    /// `effects` are then empty, and every mode carries its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modal: Option<Modal>,
}

/// An ability a player can activate by paying its cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ActivatedAbility {
    /// The oracle text this was compiled from.
    pub text: String,
    /// What activating it costs.
    pub costs: Vec<Cost>,
    /// The choices made as it is activated.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<TargetSpec>,
    /// What happens on resolution, in order; `[]` when `modal` says it instead.
    pub effects: Vec<Effect>,
    /// The modes, for an ability that says "choose one —", as on a spell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modal: Option<Modal>,
    /// Whether it is a mana ability — one that produces mana, targets nothing
    /// and therefore never uses the stack (CR 605).
    #[serde(default)]
    pub is_mana_ability: bool,
    /// "Activate only once", "activate only once each turn" (CR 602.5b): how
    /// often this object may activate it. A new object — one that changed
    /// zones — starts counting again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<ActivationLimit>,
    /// The zones it can be activated from, when that is not the battlefield:
    /// `["graveyard"]` for "return this card from your graveyard to the
    /// battlefield" (CR 602.1).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<Zone>,
}

impl ActivatedAbility {
    /// Whether it can be activated while its card is in this zone.
    #[must_use]
    pub fn works_from(&self, zone: Zone) -> bool {
        if self.zones.is_empty() { zone == Zone::Battlefield } else { self.zones.contains(&zone) }
    }
}

/// How many times an activated ability may be activated, and over what.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ActivationLimit {
    /// How many activations are allowed.
    pub times: u32,
    /// The span they are counted over.
    pub per: LimitPeriod,
}

/// The span an activation limit counts over.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LimitPeriod {
    /// The whole game: "activate only once".
    Game,
    /// Each turn: "activate only once each turn".
    Turn,
}

/// An ability that triggers on an event.
///
/// The two conditions are not the same thing and cards distinguish them, so the
/// DSL does too. `condition` narrows *when it triggers*: the ability only goes
/// on the stack if it holds. `intervening_if` is CR 603.4 — the ability
/// triggers, waits on the stack, and does nothing on resolution unless the
/// clause still holds. "Whenever a creature dies, **if you control a Goblin**,
/// draw a card" is the second, and losing the Goblin in response is the whole
/// reason the difference matters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TriggeredAbility {
    /// The oracle text this was compiled from.
    pub text: String,
    /// The event it watches for.
    pub on: TriggerEvent,
    /// When set, the event only triggers it while this holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    /// When set, it is re-checked on resolution and the ability does nothing if
    /// it no longer holds (CR 603.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intervening_if: Option<Condition>,
    /// Whether its controller may decline it ("you may draw a card").
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub optional: bool,
    /// "For the first time each turn": it triggers at most once per turn for
    /// each object it is on, however often the event happens.
    #[serde(default, skip_serializing_if = "crate::is_false")]
    pub first_time_each_turn: bool,
    /// The choices made as it goes on the stack.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<TargetSpec>,
    /// What happens on resolution, in order; `[]` when `modal` says it instead.
    pub effects: Vec<Effect>,
    /// The modes, for a trigger that says "choose one —", chosen as it goes on
    /// the stack (CR 603.3c), as on a spell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modal: Option<Modal>,
    /// The zones the source triggers from; the battlefield when absent.
    ///
    /// This is what makes a dies-trigger work: the ability has to be watching
    /// from the battlefield *and* still be read off the card once it is in the
    /// graveyard, so such a card lists both (CR 603.6d, and the look-back the
    /// engine's event pipeline does for leave-the-battlefield triggers).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub zones: Vec<Zone>,
}

/// The modes of a modal spell or ability, and how many of them are chosen
/// (CR 700.2).
///
/// The modes are chosen as the spell or ability is put on the stack, before its
/// targets, and only the chosen modes ask for targets: a mode whose targets
/// cannot all be chosen cannot be chosen (CR 700.2a). On resolution the chosen
/// modes run in the order they are printed, whatever order they were picked in.
///
/// "Choose one —" is `min: 1, max: 1`, which is also what both default to;
/// "choose one or both —" is `max: 2`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Modal {
    /// The fewest modes that must be chosen.
    #[serde(default = "one")]
    pub min: u32,
    /// The most modes that may be chosen; no mode is chosen twice.
    #[serde(default = "one")]
    pub max: u32,
    /// The modes, in the order they are printed.
    pub modes: Vec<Mode>,
}

/// `serde`'s default for [`Modal::min`] and [`Modal::max`]: "choose one".
const fn one() -> u32 {
    1
}

/// One mode of a modal spell or ability: one bullet of its text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Mode {
    /// The bullet's oracle text, without the bullet.
    pub text: String,
    /// The choices this mode asks for when it is chosen. A `target` reference
    /// inside the mode's `effects` counts in this list, not the ability's.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<TargetSpec>,
    /// What this mode does on resolution, in order.
    pub effects: Vec<Effect>,
}

/// A rule that applies while the source is where it applies from.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StaticAbility {
    /// The oracle text this was compiled from.
    pub text: String,
    /// The rule it imposes.
    pub effect: StaticEffect,
    /// When set, the rule applies only while this holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
}

/// An ability that replaces an event with another (CR 614).
///
/// A replacement does not use the stack and cannot be responded to: the event it
/// watches never happens, and what `replace_with` says happens instead. Applying
/// one is the first thing `emit` does with a proposed event, before anything can
/// see it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReplacementAbility {
    /// The oracle text this was compiled from.
    pub text: String,
    /// The event it watches for.
    pub event: ReplacementEvent,
    /// When set, it only applies while this holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<Condition>,
    /// What happens instead.
    pub replace_with: ReplaceWith,
}

/// What a replacement effect puts in the event's place.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ReplaceWith {
    /// These effects, instead of the event.
    Effects(ReplacementEffects),
    /// Nothing at all: the event simply does not happen. Damage prevention and
    /// "if a creature would die, exile it instead" with nothing else to do.
    Prevent,
}

/// The effects a replacement puts in the event's place.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReplacementEffects {
    /// What happens instead, in order.
    pub effects: Vec<Effect>,
}

/// Costs a permanent spell adds to its mana cost as it is cast.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CastingCostAbility {
    /// The oracle line.
    pub text: String,
    /// What has to be paid besides the mana cost.
    pub costs: Vec<crate::cost::Cost>,
}

/// Text the compiler could not express in this DSL.
///
/// This is not a failure mode, it is the measuring instrument: a closed schema
/// means a missing verb has exactly one way to show up, and `data/cards/gaps/`
/// is the list of them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct UnsupportedAbility {
    /// The oracle text that could not be compiled.
    pub text: String,
    /// Why, in one line: which verb or shape was missing.
    pub reason: String,
    /// What would be needed to support it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<Proposal>,
}

/// A proposed addition to the DSL, written by whatever failed to compile a card.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Proposal {
    /// The verb or variant being proposed, e.g. `"exile"`.
    pub name: String,
    /// What it would do.
    pub description: String,
    /// A sketch of the parameters it would take. Free-form JSON: it is a
    /// suggestion for a human, not something the engine ever executes.
    pub example_params: serde_json::Value,
}
