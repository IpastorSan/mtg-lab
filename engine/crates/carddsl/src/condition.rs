//! Yes-or-no questions an ability asks about the game.
//!
//! Conditions gate a static ability ("as long as you control a Goblin"), pick
//! the branch of an [`crate::effect::IfEffect`], and are re-checked on
//! resolution as a triggered ability's intervening-if clause (CR 603.4). They
//! never change the game, so the engine can evaluate one at any time without
//! side effects.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Amount, CompareOp};
use crate::selector::{ObjectSelector, PlayerSelector, Ref};
use crate::trigger::{TriggerEvent, TriggerStep};

/// Something the engine can check about the current game state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Condition {
    /// Compare two amounts.
    Compare(CompareCondition),
    /// At least one object matches a selector.
    Exists(ExistsCondition),
    /// One named object matches a selector — "if it is a creature", "if the
    /// target is tapped".
    Matches(MatchesCondition),
    /// The spell was kicked.
    WasKicked,
    /// It is the controller's turn.
    IsYourTurn,
    /// The game is in a given step.
    Phase(PhaseCondition),
    /// The source is attacking.
    SelfIsAttacking,
    /// The source is blocking.
    SelfIsBlocking,
    /// Something happened earlier this turn — the "if a creature died this turn"
    /// wording, which needs the turn's history rather than its state.
    ThisTurn(ThisTurnCondition),
    /// The negation of another condition.
    Not(NotCondition),
    /// Every listed condition holds.
    And(AndCondition),
    /// At least one listed condition holds.
    Or(OrCondition),
}

impl Condition {
    /// The wire name of this question, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Compare(_) => "compare",
            Self::Exists(_) => "exists",
            Self::Matches(_) => "matches",
            Self::WasKicked => "wasKicked",
            Self::IsYourTurn => "isYourTurn",
            Self::Phase(_) => "phase",
            Self::SelfIsAttacking => "selfIsAttacking",
            Self::SelfIsBlocking => "selfIsBlocking",
            Self::ThisTurn(_) => "thisTurn",
            Self::Not(_) => "not",
            Self::And(_) => "and",
            Self::Or(_) => "or",
        }
    }
}

/// Compare two amounts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CompareCondition {
    /// The left-hand amount.
    pub left: Amount,
    /// How to compare the two.
    pub op: CompareOp,
    /// The right-hand amount.
    pub right: Amount,
}

/// At least one object matches a selector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExistsCondition {
    /// What has to exist.
    pub selector: ObjectSelector,
}

/// One named object matches a selector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MatchesCondition {
    /// Which object is being asked about.
    pub object: Ref,
    /// What it has to be.
    pub selector: ObjectSelector,
}

/// The game is in a given step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PhaseCondition {
    /// Which step.
    pub step: TriggerStep,
    /// Whose turn it has to be.
    pub whose: PlayerSelector,
}

/// Something happened earlier this turn.
///
/// The engine keeps the turn's events, so this is a question about history and
/// not about the board: "if a creature died this turn" is true even though the
/// creature is no longer anywhere to be found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ThisTurnCondition {
    /// The event to look back for, described the way a trigger describes one.
    pub event: TriggerEvent,
    /// How many times it has to have happened.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_least: Option<Amount>,
}

/// The negation of another condition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct NotCondition {
    /// The condition being negated.
    pub condition: Box<Condition>,
}

/// Every listed condition holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AndCondition {
    /// The conditions, all of which must hold.
    pub conditions: Vec<Condition>,
}

/// At least one listed condition holds.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OrCondition {
    /// The conditions, one of which must hold.
    pub conditions: Vec<Condition>,
}
