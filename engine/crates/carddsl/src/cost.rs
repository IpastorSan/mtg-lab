//! What a player pays.
//!
//! A cost is a list of these, and the engine pays them in order. The same list
//! serves activated abilities, equip, kicker, ward and "unless its controller
//! pays", because "what you pay" does not change with where the payment was
//! demanded.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::{Amount, CounterKind};
use crate::selector::{ObjectSelector, Ref, Zone};

/// One component of a cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Cost {
    /// Mana, in Scryfall symbol notation.
    Mana(ManaCost),
    /// Tap the source — the `{T}` symbol.
    Tap,
    /// Untap the source — the `{Q}` symbol.
    Untap,
    /// Sacrifice a permanent.
    Sacrifice(SacrificeCost),
    /// Pay life.
    PayLife(PayLifeCost),
    /// Discard cards.
    Discard(DiscardCost),
    /// Take counters off a permanent.
    RemoveCounters(RemoveCountersCost),
    /// Exile cards from a zone, as a graveyard cost does.
    ExileFrom(ExileFromCost),
    /// Spend loyalty counters, which is how a planeswalker ability is activated
    /// (CR 606.2): positive adds them, negative removes them.
    Loyalty(LoyaltyCost),
}

impl Cost {
    /// The wire name of this cost, as `kind` spells it.
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::Mana(_) => "mana",
            Self::Tap => "tap",
            Self::Untap => "untap",
            Self::Sacrifice(_) => "sacrifice",
            Self::PayLife(_) => "payLife",
            Self::Discard(_) => "discard",
            Self::RemoveCounters(_) => "removeCounters",
            Self::ExileFrom(_) => "exileFrom",
            Self::Loyalty(_) => "loyalty",
        }
    }
}

/// Mana written the way Scryfall writes it: `{2}{B}`, `{W/U}`, `{X}`.
///
/// The symbols stay a string here. The engine's `mana` module parses them into
/// a real mana cost; putting the parser in this crate would mean two places to
/// fix when a hybrid symbol surprises us.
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
    /// What it has to be, when the player picks rather than the card naming it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<ObjectSelector>,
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

/// Take counters off a permanent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RemoveCountersCost {
    /// What they come off; `self` is the common case.
    pub what: Ref,
    /// Which kind.
    pub counter: CounterKind,
    /// How many.
    pub amount: Amount,
}

/// Exile cards from a zone as a cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExileFromCost {
    /// Which zone they come from.
    pub zone: Zone,
    /// What they have to be; any card when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<ObjectSelector>,
    /// How many.
    pub amount: Amount,
}

/// Spend loyalty counters (CR 606.2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LoyaltyCost {
    /// The printed number: `+1` adds a counter, `-3` removes three.
    pub change: i32,
}
