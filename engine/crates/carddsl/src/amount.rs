//! Numbers an ability computes when it resolves.
//!
//! A number in an ability is rarely a literal: "deals damage equal to its power"
//! and "draw X cards" are numbers the engine has to work out at resolution time.
//! `Amount` is therefore a little expression tree, and a literal `3` is just its
//! simplest node.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::selector::{ObjectSelector, Ref};

/// A number the engine computes when the ability resolves.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Amount {
    /// A literal number. Negative values are allowed, for `-1/-1` style effects.
    Const(ConstAmount),
    /// The value chosen for `{X}` when the spell or ability was paid for.
    X,
    /// A value bound earlier in the same ability by a binding effect.
    Var(VarAmount),
    /// How many objects match a selector.
    Count(CountAmount),
    /// How many counters of one kind sit on an object.
    CountersOn(CountersOnAmount),
    /// The current power of an object, after layers.
    PowerOf(PowerOfAmount),
    /// The current toughness of an object, after layers.
    ToughnessOf(ToughnessOfAmount),
    /// The mana value of an object (CR 202.3), counting the X chosen for a
    /// spell while it is on the stack.
    ManaValueOf(ManaValueOfAmount),
    /// A player's current life total.
    Life(LifeAmount),
    /// How many cards a player is holding.
    HandSize(HandSizeAmount),
    /// A value captured when the ability triggered, such as the damage dealt.
    Triggered(TriggeredAmount),
    /// `left + right`.
    Add(BinaryAmount),
    /// `left - right`, floored at nothing: the engine may produce a negative.
    Sub(BinaryAmount),
    /// `left * right`.
    Mul(BinaryAmount),
    /// The larger of the two.
    Max(BinaryAmount),
    /// The smaller of the two.
    Min(BinaryAmount),
    /// Half of another amount, rounded as Magic always makes you say.
    Half(HalfAmount),
}

/// A literal number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConstAmount {
    /// The number itself.
    pub value: i32,
}

/// A value bound earlier in the same ability.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VarAmount {
    /// The name the binding effect gave it.
    pub name: String,
}

/// How many objects match a selector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CountAmount {
    /// The objects to count, for example "creatures you control".
    pub of: ObjectSelector,
}

/// How many counters of one kind sit on an object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CountersOnAmount {
    /// The object whose counters are being counted.
    pub object: Ref,
    /// Which counters to count.
    pub counter: CounterKind,
}

/// The current power of an object.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PowerOfAmount {
    /// The object to read power from.
    pub object: Ref,
}

/// The mana value of an object: "where X is the mana value of that spell".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ManaValueOfAmount {
    /// The object to read it from; read from where it was if it has moved.
    pub object: Ref,
}

/// The current toughness of an object: "life equal to that creature's toughness".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToughnessOfAmount {
    /// The object to read toughness from.
    pub object: Ref,
}

/// A player's current life total.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LifeAmount {
    /// Whose life total to read.
    pub player: Ref,
}

/// How many cards a player is holding.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HandSizeAmount {
    /// Whose hand to count.
    pub player: Ref,
}

/// A value captured when the ability triggered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TriggeredAmount {
    /// The name the trigger gave the captured value, such as `"damage"`.
    pub var: String,
}

/// Two amounts combined by one arithmetic operation.
///
/// One struct serves `add`, `sub`, `mul`, `max` and `min`: they differ only in
/// what the engine does with the two operands, never in their shape.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BinaryAmount {
    /// The left operand.
    pub left: Box<Amount>,
    /// The right operand.
    pub right: Box<Amount>,
}

/// Half of another amount.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HalfAmount {
    /// The amount to halve.
    pub of: Box<Amount>,
    /// Which way to round, because Magic never leaves that implicit.
    pub round: Rounding,
}

/// Which way a division rounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Rounding {
    /// Round up, as "half of X, rounded up" does.
    Up,
    /// Round down.
    Down,
}

/// The kinds of counter the v0 engine knows about.
///
/// The names are the ones printed on cards, so the compiler can copy them
/// straight out of the oracle text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum CounterKind {
    /// A `+1/+1` counter.
    #[serde(rename = "+1/+1")]
    PlusOnePlusOne,
    /// A `-1/-1` counter.
    #[serde(rename = "-1/-1")]
    MinusOneMinusOne,
    /// A loyalty counter on a planeswalker.
    #[serde(rename = "loyalty")]
    Loyalty,
    /// A charge counter.
    #[serde(rename = "charge")]
    Charge,
    /// A stun counter.
    #[serde(rename = "stun")]
    Stun,
    /// A shield counter.
    #[serde(rename = "shield")]
    Shield,
    /// An incubation counter, which a card counts up to make something.
    #[serde(rename = "incubation")]
    Incubation,
}

impl CounterKind {
    /// The name the card prints and the wire spells, `+1/+1`.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::PlusOnePlusOne => "+1/+1",
            Self::MinusOneMinusOne => "-1/-1",
            Self::Loyalty => "loyalty",
            Self::Charge => "charge",
            Self::Stun => "stun",
            Self::Shield => "shield",
            Self::Incubation => "incubation",
        }
    }
}

/// A comparison an `ObjectSelector` or a condition applies to a number.
///
/// The compared-against amount is boxed because the types are mutually
/// recursive — "creatures with power greater than the number of Goblins you
/// control" is an `Amount` inside a selector inside an `Amount` — and Rust wants
/// one pointer somewhere in that loop so the size is finite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Comparison {
    /// How to compare.
    pub op: CompareOp,
    /// What to compare against.
    pub value: Box<Amount>,
}

/// The comparison operators.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CompareOp {
    /// Equal to.
    Eq,
    /// Not equal to.
    Ne,
    /// Strictly less than.
    Lt,
    /// Less than or equal to.
    Le,
    /// Strictly greater than.
    Gt,
    /// Greater than or equal to.
    Ge,
}

#[cfg(test)]
mod tests {
    use super::CounterKind;

    #[test]
    fn a_counter_kind_is_named_as_the_wire_spells_it() {
        use CounterKind::{
            Charge, Incubation, Loyalty, MinusOneMinusOne, PlusOnePlusOne, Shield, Stun,
        };
        for kind in [PlusOnePlusOne, MinusOneMinusOne, Loyalty, Charge, Stun, Shield, Incubation] {
            assert_eq!(serde_json::to_value(kind).unwrap(), kind.name(), "{kind:?}");
        }
    }
}
