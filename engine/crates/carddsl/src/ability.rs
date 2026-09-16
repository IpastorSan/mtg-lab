//! The seven shapes an ability can have.
//!
//! Everything a card does is one of these, and the interpreter matches on all
//! seven. v0 fills in `keyword`, `spell`, `activated`, `static` and
//! `unsupported`; `triggered` and `replacement` are placeholders that carry only
//! their oracle text until v1 defines the trigger and replacement event
//! vocabularies. They exist now on purpose: the `kind` values, and therefore the
//! shape of the schema the TypeScript compiler generates against, do not change
//! when v1 fills them in.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::condition::Condition;
use crate::cost::Cost;
use crate::effect::Effect;
use crate::keyword::Keyword;
use crate::selector::TargetSpec;
use crate::static_effect::StaticEffect;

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
    /// **v1 placeholder.** An ability that triggers on an event.
    Triggered(TriggeredAbility),
    /// A rule that applies while the source is where it applies from.
    Static(StaticAbility),
    /// **v1 placeholder.** An ability that replaces an event with another.
    Replacement(ReplacementAbility),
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
            Self::Keyword(_)
            | Self::Triggered(_)
            | Self::Static(_)
            | Self::Replacement(_)
            | Self::Unsupported(_) => &[],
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
    /// What happens on resolution, in order.
    pub effects: Vec<Effect>,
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
    /// What happens on resolution, in order.
    pub effects: Vec<Effect>,
    /// Whether it is a mana ability — one that produces mana, targets nothing
    /// and therefore never uses the stack (CR 605).
    #[serde(default)]
    pub is_mana_ability: bool,
}

/// **v1 placeholder.** An ability that triggers on an event.
///
/// v1 adds `on`, `condition`, `intervening_if`, `optional`, `targets`, `effects`
/// and `zones`. Until then a compiler that meets a triggered ability should emit
/// [`Ability::Unsupported`], so the gap is counted.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TriggeredAbility {
    /// The oracle text this was compiled from.
    pub text: String,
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

/// **v1 placeholder.** An ability that replaces an event with another.
///
/// v1 adds `event`, `condition` and `replace_with`. Until then a compiler that
/// meets a replacement effect should emit [`Ability::Unsupported`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReplacementAbility {
    /// The oracle text this was compiled from.
    pub text: String,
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
