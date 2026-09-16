//! The card DSL: the data every compiled card is expressed in.
//!
//! This crate will own the `CardDef` / `Ability` / `Effect` type tree, the JSON
//! Schema exported from it (`mtg-engine schema`), and the strict validation a
//! card must pass before a game will load it. It describes rules, it never runs
//! them — `engine` interprets these types and `packages/cards` generates them,
//! so this crate is the seam between the Rust and TypeScript halves of the repo.
//!
//! # Rust idiom this crate leans on: data-carrying enums
//!
//! An ability is not a trait object or a string parsed at runtime; it is one
//! `enum Ability { Keyword { .. }, Spell { .. }, Triggered { .. }, .. }`. The set
//! of things a card can do is therefore closed and known at compile time, so
//! every `match` in the interpreter must handle every variant or the build
//! fails. That is how a missing DSL verb announces itself, instead of becoming a
//! silent no-op at the table.

/// Version of the DSL these types describe.
///
/// It is part of the compiler cache key, so bumping it invalidates every
/// compiled card and forces a recompile against the new shape.
pub const SCHEMA_VERSION: u32 = 0;

/// How well the engine can play a given card.
///
/// Recorded per card in `data/cards/support.json`, which the deck builder
/// filters on so a deck can never contain something the engine would choke on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SupportStatus {
    /// Every ability compiles to DSL the interpreter implements.
    Supported,
    /// Some abilities compiled; at least one is `Unsupported`.
    Partial,
    /// The card cannot be expressed in the DSL at all (layout or keyword).
    Unsupported,
    /// It compiled, but its generated tests fail; a human has to look.
    NeedsReview,
}

impl SupportStatus {
    /// Whether a card with this status may enter a deck the engine runs.
    #[must_use]
    pub const fn is_playable(self) -> bool {
        matches!(self, Self::Supported)
    }
}

#[cfg(test)]
mod tests {
    use super::SupportStatus;

    #[test]
    fn only_fully_supported_cards_are_playable() {
        assert!(SupportStatus::Supported.is_playable());
        assert!(!SupportStatus::Partial.is_playable());
        assert!(!SupportStatus::Unsupported.is_playable());
        assert!(!SupportStatus::NeedsReview.is_playable());
    }
}
