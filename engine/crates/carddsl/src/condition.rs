//! Yes-or-no questions an ability asks about the game.
//!
//! Conditions gate a static ability ("as long as you control a Goblin") and pick
//! the branch of an [`crate::effect::IfEffect`]. They never change the game, so
//! the engine can evaluate one at any time without side effects.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Amount, CompareOp};
use crate::selector::ObjectSelector;

/// Something the engine can check about the current game state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Condition {
    /// Compare two amounts.
    Compare(CompareCondition),
    /// At least one object matches a selector.
    Exists(ExistsCondition),
    /// The spell was kicked.
    WasKicked,
    /// It is the controller's turn.
    IsYourTurn,
    /// The negation of another condition.
    Not(NotCondition),
    /// Every listed condition holds.
    And(AndCondition),
    /// At least one listed condition holds.
    Or(OrCondition),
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
