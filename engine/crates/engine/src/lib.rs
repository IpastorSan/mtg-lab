//! The rules engine: everything that decides what is legal and what happens.
//!
//! This crate owns [`GameState`], the resumable interpreter
//! ([`advance`](advance::advance)), the event pipeline, and — as the milestones
//! land — the layer system, combat, state-based actions and the scenario runner.
//! It has no I/O and no clock: given the same card index, seed and decisions it
//! produces the same game, every time, which is what makes replays, snapshots
//! and parallel games possible.
//!
//! # Rust idiom this crate leans on: ownership as the state machine
//!
//! [`advance`](advance::advance) takes a [`GameState`] **by value** and hands a
//! new one back. There is no shared mutable game anywhere, so no aliasing, no
//! defensive copies and no "who mutated this?" bugs; a caller that wants the
//! previous state simply kept its own. The [`CardIndex`], by contrast, is passed
//! **by shared reference** everywhere: it is immutable for a whole run and read
//! by every game in a parallel benchmark at once.
//!
//! A decision that would need to ask a player mid-resolution parks a
//! continuation in [`GameState::frames`] — data, not a callback — which is also
//! why the whole game serialises. See [`frames`] for why that matters.
//!
//! # Where to start reading
//!
//! | Module | What lives there |
//! | --- | --- |
//! | [`state`] | the game as plain data, and what is deliberately not in it |
//! | [`mod@advance`] | the core loop: turns, steps, priority, the mulligan |
//! | [`cast`] | CR 601: announcing, targeting, paying, and resolving |
//! | [`combat`] | CR 506–510: attacking, blocking and combat damage |
//! | [`frames`] | resolution you can pause and serialise |
//! | [`interpreter`] | one arm per verb: what a card actually does |
//! | [`keywords`] | the abilities the engine writes for equip and ward |
//! | [`triggers`] | event to trigger, APNAP queueing, the look-back |
//! | [`replacements`] | the events that never happen (CR 614) |
//! | [`attach`] | Auras and Equipment, and the two references that must agree |
//! | [`mana`] | mana costs, the pool, and the auto-tapper |
//! | [`layers`] | what an object *currently* is, after continuous effects |
//! | [`sba`] | the rules that fire themselves (CR 704) |
//! | [`decision`] | every question a player can be asked, and its answer |
//! | [`events`] | what happened, and the one funnel it comes through |
//! | [`view`] | the same game with the other player's cards redacted |
//! | [`rng`] | the only randomness, seeded from a string and serialised |
//! | [`testing`] | running a `carddsl::Scenario`, and the pilot the tests share |

pub mod advance;
pub mod attach;
pub mod cast;
pub mod combat;
pub(crate) mod costs;
pub mod decision;
pub mod error;
pub mod events;
pub mod frames;
pub mod interpreter;
pub mod keywords;
pub mod layers;
pub mod mana;
pub mod replacements;
pub mod rng;
pub mod sba;
pub mod state;
pub mod testing;
pub mod triggers;
pub mod view;

pub use crate::advance::{DeckConfig, GameConfig, StepResult, advance, legality_of, new_game};
pub use crate::decision::{Decision, DecisionRequest};
pub use crate::error::EngineError;
pub use crate::events::GameEvent;
pub use crate::layers::{Characteristics, characteristics};
pub use crate::mana::{Mana, ManaCost, ManaPlan};
pub use crate::state::{CardIndex, CardKey, GameState, ObjectId, ObjectRef, PlayerId};
pub use crate::view::{PlayerView, view_for};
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
