//! The verbs: what actually happens when a spell or ability resolves.
//!
//! An ability is a list of these, resolved in order. v0 carries the ten verbs
//! the M0 cards need; `docs/engine-design.md` lists the ~55 of v1. The set is
//! deliberately closed — a text the compiler cannot express with these verbs has
//! to come back as [`crate::ability::Ability::Unsupported`] instead of as a
//! plausible-looking approximation, which is how gaps get counted rather than
//! played.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::Amount;
use crate::condition::Condition;
use crate::duration::Duration;
use crate::selector::Ref;

/// One thing that happens when an ability resolves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Effect {
    /// Deal damage to a creature, a player, a planeswalker or a battle.
    DealDamage(DealDamage),
    /// Destroy a permanent. Indestructible and regeneration are the engine's problem.
    Destroy(Destroy),
    /// Change power and toughness for a while.
    PumpPt(PumpPt),
    /// A player gains life.
    GainLife(GainLife),
    /// A player loses life.
    LoseLife(LoseLife),
    /// A player draws cards.
    Draw(Draw),
    /// Tap a permanent.
    Tap(Tap),
    /// Untap a permanent.
    Untap(Untap),
    /// Create token copies of a token definition.
    CreateToken(CreateToken),
    /// Branch on a condition.
    If(IfEffect),
}

/// Deal damage to something.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DealDamage {
    /// What is dealt damage.
    pub target: Ref,
    /// How much.
    pub amount: Amount,
}

/// Destroy a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Destroy {
    /// What is destroyed.
    pub target: Ref,
}

/// Change power and toughness for a while.
///
/// The wire name is `pumpPt`: every `kind` in this DSL is the camelCase of its
/// Rust variant, with no exceptions to remember.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PumpPt {
    /// What is pumped.
    pub target: Ref,
    /// Power change; negative shrinks.
    pub power: Amount,
    /// Toughness change; negative shrinks.
    pub toughness: Amount,
    /// How long it lasts.
    pub duration: Duration,
}

/// A player gains life.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GainLife {
    /// Who gains it.
    pub player: Ref,
    /// How much.
    pub amount: Amount,
}

/// A player loses life.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LoseLife {
    /// Who loses it.
    pub player: Ref,
    /// How much.
    pub amount: Amount,
}

/// A player draws cards.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Draw {
    /// Who draws.
    pub player: Ref,
    /// How many cards.
    pub amount: Amount,
}

/// Tap a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Tap {
    /// What is tapped.
    pub target: Ref,
}

/// Untap a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Untap {
    /// What is untapped.
    pub target: Ref,
}

/// Create tokens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CreateToken {
    /// Who gets them.
    pub controller: Ref,
    /// The key of the token definition, e.g. `"token:food"`.
    ///
    /// Tokens are hand-written [`crate::card::CardDef`]s in `data/tokens/`, not
    /// something the compiler invents, so that "a Food token" means exactly one
    /// thing across every card that makes one.
    pub token: String,
    /// How many.
    pub count: Amount,
}

/// Branch on a condition.
///
/// Named `IfEffect` because `If` is a Rust keyword; on the wire it is `"if"`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct IfEffect {
    /// What decides the branch.
    pub condition: Condition,
    /// What happens when it holds.
    pub then: Vec<Effect>,
    /// What happens when it does not; nothing when absent.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub otherwise: Vec<Effect>,
}
