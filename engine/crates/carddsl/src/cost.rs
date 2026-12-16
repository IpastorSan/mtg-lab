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
    /// Take counters off any of the payer's permanents matching a selector,
    /// spread however the payer likes: "removing six counters from among
    /// creatures you control".
    RemoveCountersAmong(RemoveCountersAmongCost),
    /// Exile cards from a zone, as a graveyard cost does.
    ExileFrom(ExileFromCost),
    /// Spend loyalty counters, which is how a planeswalker ability is activated
    /// (CR 606.2): positive adds them, negative removes them.
    Loyalty(LoyaltyCost),
    /// One of several costs, the payer's choice: "sacrifice a creature or pay
    /// {3}{B}". Only the alternatives the payer could pay are offered.
    OneOf(OneOfCost),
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
///
/// Either the card names it — `what: self`, "Sacrifice this token" — or the
/// payer picks one of their own permanents matching `selector` as the cost is
/// paid: "Sacrifice a Goblin" is `selector` alone, with no `what`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SacrificeCost {
    /// What is sacrificed, when the card names it; `self` is the common case.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub what: Option<Ref>,
    /// What it has to be, when the payer picks: one permanent they control that
    /// matches it, chosen as the cost is paid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selector: Option<ObjectSelector>,
}

impl SacrificeCost {
    /// Whether this sacrifices the source itself rather than a chosen permanent.
    #[must_use]
    pub fn is_self(&self) -> bool {
        matches!(self.what, Some(Ref::This))
    }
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

/// Take counters off the payer's permanents matching a selector, as many from
/// each as the payer chooses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RemoveCountersAmongCost {
    /// The permanents they may come off; the payer's own, on the battlefield.
    pub selector: ObjectSelector,
    /// Which kind; any kind at all when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter: Option<CounterKind>,
    /// How many, in all.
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

/// One of several costs, the payer's choice.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct OneOfCost {
    /// The alternatives, each a whole cost paid in full; at least two.
    pub options: Vec<Vec<Cost>>,
}

/// Spend loyalty counters (CR 606.2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LoyaltyCost {
    /// The printed number: `+1` adds a counter, `-3` removes three.
    pub change: i32,
}
