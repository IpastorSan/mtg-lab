//! The only randomness in the engine, and it is reproducible.
//!
//! A game gets one [`RngState`], it lives inside the [`crate::state::GameState`]
//! and it is serialised with it, so "the same seed plays the same game" holds
//! across a save, a replay and a bridge restart. Nothing in the engine calls a
//! thread-local generator, a clock or the OS: if it did, a failing fuzz seed
//! would not reproduce, which is the one thing a rules engine's test suite needs.
//!
//! The generator is **xoshiro128\*\***: small state (16 bytes), fast, and good
//! enough for shuffling a 60-card deck. It is not cryptographic and does not
//! need to be — nobody is betting money on our coin flip.
//!
//! The seed is a *string* because that is what a benchmark run wants to pass
//! around (`"match-7:game-3"`), and a string is what appears in a result file
//! when a human has to reproduce a game by hand.

use rand_xoshiro::Xoshiro128StarStar;
use rand_xoshiro::rand_core::{Rng, SeedableRng};
use serde::{Deserialize, Serialize};

/// The generator and the seed it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RngState {
    /// The seed this generator was built from, kept for logs and replays.
    seed: String,
    /// The generator itself, serialised word for word by `rand_xoshiro`.
    engine: Xoshiro128StarStar,
}

impl RngState {
    /// Build a generator from a seed string.
    #[must_use]
    pub fn from_seed(seed: &str) -> Self {
        Self { seed: seed.to_owned(), engine: Xoshiro128StarStar::seed_from_u64(hash_seed(seed)) }
    }

    /// The seed string this generator was built from.
    #[must_use]
    pub fn seed(&self) -> &str {
        &self.seed
    }

    /// The next raw 32-bit number.
    pub fn next_u32(&mut self) -> u32 {
        self.engine.next_u32()
    }

    /// A number in `0..bound`, with no modulo bias.
    ///
    /// Rejection sampling: take the largest multiple of `bound` that fits in a
    /// `u32` and throw away draws above it. `x % bound` alone would make the
    /// first few values very slightly likelier, and a biased shuffle is exactly
    /// the kind of thing nobody notices until a benchmark number is wrong.
    ///
    /// # Panics
    ///
    /// If `bound` is zero: there is no number below zero to return, and every
    /// caller here has already checked the collection is non-empty.
    pub fn below(&mut self, bound: u32) -> u32 {
        assert!(bound > 0, "below(0) has no answer");
        let limit = u32::MAX - (u32::MAX % bound) - 1;
        loop {
            let draw = self.next_u32();
            if draw <= limit {
                return draw % bound;
            }
        }
    }

    /// Shuffle in place, Fisher-Yates from the back.
    ///
    /// Written out rather than taken from `rand`'s `SliceRandom` so that the
    /// exact sequence of draws is visible here: it is part of what a seed
    /// reproduces, and a future version of a helper crate changing its sampling
    /// strategy would silently invalidate every stored replay.
    pub fn shuffle<T>(&mut self, items: &mut [T]) {
        let Ok(len) = u32::try_from(items.len()) else {
            return; // a four-billion-card library is not a thing.
        };
        for i in (1..len).rev() {
            let j = self.below(i + 1);
            items.swap(i as usize, j as usize);
        }
    }
}

/// Fold a seed string into the 64 bits `Xoshiro128StarStar` wants.
///
/// FNV-1a: five lines, no dependency, and stable forever — which matters,
/// because changing this function changes every game every stored seed produces.
#[must_use]
pub fn hash_seed(seed: &str) -> u64 {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x1000_0000_01b3;
    let mut hash = OFFSET_BASIS;
    for byte in seed.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(PRIME);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::RngState;

    #[test]
    fn the_same_seed_shuffles_the_same_way() {
        let mut deck_a: Vec<u32> = (0..60).collect();
        let mut deck_b = deck_a.clone();
        RngState::from_seed("game-1").shuffle(&mut deck_a);
        RngState::from_seed("game-1").shuffle(&mut deck_b);
        assert_eq!(deck_a, deck_b);
    }

    #[test]
    fn a_different_seed_shuffles_differently() {
        let mut deck_a: Vec<u32> = (0..60).collect();
        let mut deck_b = deck_a.clone();
        RngState::from_seed("game-1").shuffle(&mut deck_a);
        RngState::from_seed("game-2").shuffle(&mut deck_b);
        assert_ne!(deck_a, deck_b);
    }

    #[test]
    fn a_shuffle_keeps_every_card() {
        let mut deck: Vec<u32> = (0..60).collect();
        RngState::from_seed("game-1").shuffle(&mut deck);
        deck.sort_unstable();
        assert_eq!(deck, (0..60).collect::<Vec<u32>>());
    }

    #[test]
    fn a_generator_survives_a_round_trip() {
        let mut before = RngState::from_seed("game-1");
        before.next_u32();
        let json = serde_json::to_string(&before).expect("an rng serialises");
        let mut after: RngState = serde_json::from_str(&json).expect("and deserialises");
        assert_eq!(before, after);
        assert_eq!(before.next_u32(), after.next_u32());
    }
}
