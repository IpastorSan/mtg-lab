//! The native match runner: many games of `engine`, as fast as the CPU allows.
//!
//! This crate owns the scripted pilots, the loop that plays one game, the fuzz
//! run that hunts for panics and rule violations, replay verification, and the
//! result JSON — the same shape the TypeScript arena writes, so the viewer and
//! the analysis code are shared. LLM pilots never live here; they sit behind the
//! bridge, because anything that waits on a network call does not belong in a
//! loop measured in microseconds.
//!
//! # Where to start reading
//!
//! | Module | What lives there |
//! | --- | --- |
//! | [`cards`] | where a native run gets its card definitions, and their hash |
//! | [`deck`] | decklists into sixty cards the engine can play |
//! | [`pilot`] | the `Pilot` trait, and one that answers at random |
//! | [`greedy`] | the pilot that plays the obvious line, for free opponents |
//! | [`policy`] | a trained network as a pilot, and the dataset it learns from |
//! | [`run`] | one game, from the shuffle to the last state-based action |
//! | [`fuzz`] | the invariants, and thousands of games to check them against |
//! | [`replay`] | a recorded game, played again, and proved identical |
//!
//! One game is [`run::run_game`]; a whole match of them, over rayon and written
//! down in the shape the TypeScript arena writes, is [`run::run_match`].
//!
//! # Rust idiom this crate leans on: fearless parallelism
//!
//! One game is sequential by the rules of Magic, so the parallelism is *across*
//! games: each worker owns its own `GameState` outright. Because `advance` moves
//! state instead of sharing it, there is nothing to lock, and rayon's
//! `par_iter()` will be safe by construction rather than by review.

pub mod cards;
pub mod deck;
pub mod fuzz;
pub mod greedy;
pub mod pilot;
pub mod policy;
pub mod replay;
pub mod run;

pub use crate::greedy::{GreedyPilot, greedy_pilots};
pub use crate::pilot::{Pilot, RandomPilot, random_pilots};
pub use crate::policy::PolicyPilot;
pub use crate::replay::{ReplayRequest, ReplayResult, replay};
pub use crate::run::{GameOutcome, GameRecord, RunError, arena_rules, run_game};
pub use engine::SupportStatus;

/// Derive the seed of game `index` in a match from the match seed.
///
/// A match is reproducible from one number: every game seed, and therefore every
/// shuffle and every coin flip, follows from it. This is the splitmix64 finaliser,
/// which spreads adjacent indices across the whole 64-bit range.
#[must_use]
pub const fn game_seed(match_seed: u64, index: u64) -> u64 {
    let mut z = match_seed.wrapping_add(index.wrapping_mul(0x9e37_79b9_7f4a_7c15));
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// The seed string of game `index` of a run seeded `seed`, as game files hold it.
///
/// One spelling for every runner that derives game seeds — matches and
/// recordings — so game `i` of a recording is game `i` of a match on the same
/// seed, and a recorded game can be looked at with the match tools.
#[must_use]
pub fn game_seed_hex(seed: &str, index: usize) -> String {
    format!("{:016x}", game_seed(engine::rng::hash_seed(seed), index as u64))
}

/// Whether a match between these two decks may start.
///
/// Both decks must be fully supported; a partially supported deck would produce
/// a benchmark number that does not mean what it says.
#[must_use]
pub fn match_is_runnable(deck_a: &[SupportStatus], deck_b: &[SupportStatus]) -> bool {
    engine::deck_is_playable(deck_a) && engine::deck_is_playable(deck_b)
}

#[cfg(test)]
mod tests {
    use super::{SupportStatus, game_seed, match_is_runnable};

    #[test]
    fn game_seeds_are_deterministic_and_distinct() {
        assert_eq!(game_seed(1, 0), game_seed(1, 0));
        assert_ne!(game_seed(1, 0), game_seed(1, 1));
        assert_ne!(game_seed(1, 0), game_seed(2, 0));
    }

    #[test]
    fn a_match_needs_two_supported_decks() {
        let good = [SupportStatus::Supported];
        let bad = [SupportStatus::Unsupported];
        assert!(match_is_runnable(&good, &good));
        assert!(!match_is_runnable(&good, &bad));
    }

    #[test]
    fn a_match_seed_and_an_index_always_name_the_same_game() {
        // What this pins is stability, not arithmetic: `hash_seed` multiplies by
        // `0x1000_0000_01b3`, which is FNV-1a's prime with one zero more, so
        // these are the engine's numbers rather than the textbook ones — and
        // changing them would change every game every stored seed produces,
        // which is the property a replay depends on. `packages/arena/src/seed.ts`
        // derives its own seeds the same way with the standard prime and says
        // why the two sides differ.
        assert_eq!(engine::rng::hash_seed("bench"), 0x770e_995e_896d_1d39);
        assert_eq!(game_seed(engine::rng::hash_seed("bench"), 0), 0xa72b_7520_50af_e382);
        assert_ne!(
            game_seed(engine::rng::hash_seed("bench"), 0),
            game_seed(engine::rng::hash_seed("bench"), 1)
        );
    }
}
