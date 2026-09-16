//! How long an effect keeps applying.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// How long a continuous effect created during resolution lasts.
///
/// No variant carries data, so this one is *not* tagged: it is a plain JSON
/// string (`"endOfTurn"`). Tagging it would only add a `kind` wrapper around a
/// word, and the engine never does anything with a duration but compare it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Duration {
    /// Until the cleanup step of this turn — the usual duration of a pump spell.
    EndOfTurn,
    /// Until the end of the controller's next turn.
    YourNextTurn,
    /// Until something removes it; the duration of an Aura or an anthem.
    Permanent,
    /// While the source stays attached to something (Auras and Equipment).
    WhileAttached,
    /// While the source is on the battlefield.
    WhileSourceOnBattlefield,
    /// For the rest of this turn, including checks that look back at earlier steps.
    ThisTurn,
}
