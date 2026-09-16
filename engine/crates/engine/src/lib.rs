//! The rules engine: everything that decides what is legal and what happens.
//!
//! This crate will own `GameState`, the resumable interpreter
//! (`advance(cards, state, decision) -> StepResult`), the event/replacement/
//! trigger pipeline, the layer system, combat, state-based actions and the
//! scenario runner used by the tests. It has no I/O and no clock: given the same
//! card index, seed and decisions it produces the same game, every time, which
//! is what makes replays, snapshots and parallel games possible.
//!
//! # Rust idiom this crate leans on: ownership as the state machine
//!
//! `advance` takes `GameState` **by value** and hands a new one back. There is
//! no shared mutable game anywhere, so no aliasing, no defensive copies and no
//! "who mutated this?" bugs; a caller that wants the previous state simply kept
//! its own. A decision that would need to ask a player mid-resolution parks a
//! continuation in `state.frames` — data, not a callback — which is also why the
//! whole game serialises.

pub use carddsl::SupportStatus;

/// Whether the engine can run a deck made of cards with these support statuses.
///
/// The arena refuses a match rather than silently playing without a card, so
/// benchmark results always mean what they claim to.
#[must_use]
pub fn deck_is_playable(card_statuses: &[SupportStatus]) -> bool {
    card_statuses.iter().copied().all(SupportStatus::is_playable)
}

#[cfg(test)]
mod tests {
    use super::{SupportStatus, deck_is_playable};

    #[test]
    fn one_unplayable_card_grounds_the_whole_deck() {
        assert!(deck_is_playable(&[SupportStatus::Supported; 3]));
        assert!(!deck_is_playable(&[SupportStatus::Supported, SupportStatus::Partial]));
    }
}
