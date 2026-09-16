//! What a static ability does, for as long as it is there.
//!
//! Static effects are not events: nothing "happens" when one starts applying.
//! The engine re-derives the characteristics of every object from the printed
//! card plus every static effect that applies to it, in layer order, whenever it
//! needs them — so these describe a *rule*, where [`crate::effect::Effect`]
//! describes a *change*.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::amount::Amount;
use crate::keyword::Keyword;
use crate::selector::Affected;

/// A rule a static ability imposes while it applies.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StaticEffect {
    /// Add to power and toughness — layer 7c, where anthems live.
    ModifyPt(ModifyPt),
    /// Grant keyword abilities — layer 6.
    GrantKeywords(GrantKeywords),
    /// The affected creatures can't attack.
    CantAttack(CantAttack),
    /// The affected creatures can't block.
    CantBlock(CantBlock),
}

/// Add to power and toughness.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModifyPt {
    /// Which objects this applies to.
    pub affects: Affected,
    /// Added to power; negative shrinks.
    pub power: Amount,
    /// Added to toughness; negative shrinks.
    pub toughness: Amount,
}

/// Grant keyword abilities.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GrantKeywords {
    /// Which objects this applies to.
    pub affects: Affected,
    /// The keywords they gain.
    pub keywords: Vec<Keyword>,
}

/// The affected creatures can't attack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CantAttack {
    /// Which objects this applies to.
    pub affects: Affected,
}

/// The affected creatures can't block.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CantBlock {
    /// Which objects this applies to.
    pub affects: Affected,
}
