//! What a player pays.
//!
//! A cost is a list of these, and the engine pays them in order. The same list
//! serves activated abilities, equip, kicker and ward, because "what you pay"
//! does not change with where the payment was demanded.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::Amount;
use crate::selector::{ObjectSelector, Ref};

/// One component of a cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Cost {
    /// Mana, in Scryfall symbol notation.
    Mana(ManaCost),
    /// Tap the source — the `{T}` symbol.
    Tap,
    /// Sacrifice a permanent.
    Sacrifice(SacrificeCost),
    /// Pay life.
    PayLife(PayLifeCost),
    /// Discard cards.
    Discard(DiscardCost),
}

/// Mana written the way Scryfall writes it: `{2}{B}`, `{W/U}`, `{X}`.
///
/// v0 keeps the symbols as a string. The engine parses them into a real mana
/// cost in M1; putting the parser here would mean two places to fix when a
/// hybrid symbol surprises us.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ManaCost {
    /// The symbols, e.g. `"{2}{B}"`.
    pub mana: String,
}

/// Sacrifice a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SacrificeCost {
    /// What is sacrificed; `self` is the common case ("Sacrifice this token").
    pub what: Ref,
}

/// Pay life.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PayLifeCost {
    /// How much life.
    pub amount: Amount,
}

/// Discard cards.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DiscardCost {
    /// How many cards.
    pub amount: Amount,
    /// What the discarded cards have to be; any card when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<ObjectSelector>,
}
