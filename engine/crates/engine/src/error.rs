//! What the engine refuses to do, and why.
//!
//! Every way a call into the engine can fail is one variant of [`EngineError`],
//! and every one of them is *data a pilot can read* rather than a panic: an LLM
//! answering a decision will send an id that does not exist, and the game has to
//! survive that. The bridge maps these onto its JSON-RPC error codes
//! (`docs/plan.md`), which is why the variants carry the id and a sentence and
//! not a formatted blob.
//!
//! # A note on ownership
//!
//! [`crate::advance::advance`] takes the [`crate::state::GameState`] **by
//! value**, so an `Err` consumes it. That is deliberate — the state machine is
//! the ownership of the state — but it means a caller that wants to keep the
//! game alive after an illegal decision must either clone first or ask
//! [`crate::advance::legality_of`], which answers the same question through a
//! shared reference and never mutates anything.

use thiserror::Error;

/// Everything that can go wrong inside the engine.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum EngineError {
    /// The decision named something that is not on offer.
    #[error("illegal decision `{id}`: {reason}")]
    IllegalDecision {
        /// The option id the caller sent, echoed back so a pilot can see it.
        id: String,
        /// Why it was refused, in a sentence a pilot can act on.
        reason: String,
    },
    /// A decision is pending and nothing was sent to answer it.
    #[error("the game is waiting for a {expected} decision")]
    MissingDecision {
        /// The kind of decision the game is waiting for, e.g. `priority`.
        expected: String,
    },
    /// A decision arrived when the game was not asking for one.
    #[error("no decision was requested, but a {got} decision arrived")]
    UnexpectedDecision {
        /// The kind of decision that arrived.
        got: String,
    },
    /// A card in play is not in the [`crate::state::CardIndex`] handed in.
    #[error("no card definition for `{key}`")]
    UnknownCard {
        /// The [`crate::state::CardKey`] that could not be looked up.
        key: String,
    },
    /// A cost on a card is not something the engine can parse.
    ///
    /// A card file problem rather than a pilot's: the mana cost comes from
    /// Scryfall and the ability costs from the compiler, so this means the card
    /// index handed in is wrong, and guessing what `{Q}` meant would change what
    /// the card does.
    #[error("cannot read the cost `{cost}`: {reason}")]
    InvalidCost {
        /// The cost as it was written.
        cost: String,
        /// What is wrong with it.
        reason: String,
    },
    /// The DSL asked for something this milestone does not implement yet.
    ///
    /// Never a silent no-op: a card that would quietly do half of what it says
    /// is worse than a card that refuses to resolve, because only one of the two
    /// shows up in a test run.
    #[error("not implemented yet: {what}")]
    NotImplemented {
        /// What was asked for, e.g. `effect createToken`.
        what: String,
    },
}
