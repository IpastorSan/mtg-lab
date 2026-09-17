//! Playing a recorded game again, and proving it came out the same.
//!
//! ```text
//! { cardsHash, seed, decks, decisions } -> { finalStateHash, eventCount, result }
//! ```
//!
//! That is the whole of it, and it is `docs/plan.md`'s shape, offered three
//! ways: as [`replay`] to Rust, as `mtg-engine replay file.json` to a shell, and
//! as the bridge's `replay` method to TypeScript. A golden replay is one of
//! these files committed next to the hash it must keep producing, so a change
//! that quietly alters how a game plays out fails a test instead of a benchmark.
//!
//! # Why the card set is hashed into the request
//!
//! A decision is an id — `"cast:42"`, `"card:17"` — and an id means something
//! only against the cards the game was played with. Replaying yesterday's
//! decisions against today's recompiled cards would either fail confusingly or,
//! worse, succeed and mean nothing. [`crate::cards::cards_hash`] is checked
//! first, so the failure is one sentence.
//!
//! # Rust idiom this module leans on: making the illegal state unrepresentable
//!
//! [`ReplayResult`] has no "did it work?" flag. Either a request replayed and
//! you are holding the hash, or you are holding a [`ReplayError`] that says why
//! not. There is no third value to check for, and therefore no caller that
//! forgets to.

use engine::advance::DeckConfig;
use engine::state::{CardIndex, GameState};
use serde::{Deserialize, Serialize};

use crate::cards::cards_hash;
use crate::fuzz::TURN_LIMIT;
use crate::run::{
    GameOutcome, GameRecord, RecordedDecision, RunError, arena_rules, replay_decisions,
};

/// Everything needed to play a recorded game again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayRequest {
    /// The fingerprint of the card set the decisions were recorded against.
    pub cards_hash: String,
    /// The seed the shuffle and the coin flip follow from.
    pub seed: String,
    /// The decks, in seat order.
    pub decks: Vec<DeckConfig>,
    /// Every answer, in the order they were given.
    pub decisions: Vec<RecordedDecision>,
    /// The turn the game is called a draw on; [`TURN_LIMIT`] when absent.
    ///
    /// Part of the request because it is part of what the game *was*: the same
    /// decisions against a different limit are a different game.
    #[serde(default)]
    pub turn_limit: Option<u32>,
}

impl ReplayRequest {
    /// The request that reproduces this record against this card set.
    #[must_use]
    pub fn of(record: &GameRecord, cards: &CardIndex, turn_limit: u32) -> Self {
        Self {
            cards_hash: cards_hash(cards),
            seed: record.seed.clone(),
            decks: record.decks.clone(),
            decisions: record.decisions.clone(),
            turn_limit: Some(turn_limit),
        }
    }
}

/// What replaying a request produced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayResult {
    /// The fingerprint of the final game state.
    pub final_state_hash: String,
    /// How many events the whole game produced.
    pub event_count: usize,
    /// How it ended.
    pub result: GameOutcome,
}

/// A request that could not be replayed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplayError {
    /// The decisions were recorded against a different set of cards.
    WrongCards {
        /// What the request says it was recorded against.
        expected: String,
        /// What is actually loaded.
        loaded: String,
    },
    /// The game itself would not play out.
    Game(RunError),
}

impl std::fmt::Display for ReplayError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WrongCards { expected, loaded } => write!(
                formatter,
                "this replay was recorded against card set `{expected}`, and `{loaded}` is loaded"
            ),
            Self::Game(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for ReplayError {}

/// Play a recorded game again and report what it came to.
///
/// # Errors
///
/// [`ReplayError::WrongCards`] if the card set has moved under the recording,
/// and [`ReplayError::Game`] if the engine refuses a recorded answer, runs out
/// of them, or does not finish.
pub fn replay(cards: &CardIndex, request: &ReplayRequest) -> Result<ReplayResult, ReplayError> {
    let loaded = cards_hash(cards);
    if loaded != request.cards_hash {
        return Err(ReplayError::WrongCards { expected: request.cards_hash.clone(), loaded });
    }
    let rules = arena_rules(request.turn_limit.unwrap_or(TURN_LIMIT));
    let (state, event_count) =
        replay_decisions(cards, request.decks.clone(), &request.seed, &request.decisions, rules)
            .map_err(ReplayError::Game)?;

    Ok(ReplayResult {
        final_state_hash: state_hash(&state),
        event_count,
        result: GameOutcome::of(&state),
    })
}

/// A fingerprint of a whole game state.
///
/// The serialised state, hashed: every field of [`GameState`] is in it, the
/// generator included, so two games with the same hash really did end in the
/// same position. `serde_json` writes struct fields in declaration order and the
/// one map in the state is a `BTreeMap`, so the bytes are stable across runs,
/// machines and rebuilds.
#[must_use]
pub fn state_hash(state: &GameState) -> String {
    let json = serde_json::to_string(state).unwrap_or_default();
    format!("{:016x}", engine::rng::hash_seed(&json))
}

#[cfg(test)]
mod tests {
    use super::{ReplayError, ReplayRequest, replay};
    use crate::cards::fixtures;
    use crate::deck::fixture_decks;
    use crate::fuzz::TURN_LIMIT;
    use crate::pilot::random_pilots;
    use crate::run::{arena_rules, run_game};

    #[test]
    fn a_recorded_game_replays_to_the_same_hash_twice() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let record = run_game(
            &cards,
            vec![decks[0].clone(), decks[1].clone()],
            "replay-test",
            &mut random_pilots(2),
            arena_rules(TURN_LIMIT),
        )
        .expect("a random game finishes");

        let request = ReplayRequest::of(&record, &cards, TURN_LIMIT);
        let first = replay(&cards, &request).expect("the recording replays");
        let second = replay(&cards, &request).expect("and replays again");

        assert_eq!(first, second, "a replay is not reproducible");
        assert_eq!(first.result, record.result, "the replay ended differently");
        assert_eq!(first.event_count, record.events.len());
    }

    #[test]
    fn a_replay_recorded_against_other_cards_is_refused() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let record = run_game(
            &cards,
            vec![decks[0].clone(), decks[1].clone()],
            "replay-cards",
            &mut random_pilots(2),
            arena_rules(TURN_LIMIT),
        )
        .expect("a random game finishes");

        let mut request = ReplayRequest::of(&record, &cards, TURN_LIMIT);
        request.cards_hash = "0000000000000000".to_owned();
        assert!(matches!(replay(&cards, &request), Err(ReplayError::WrongCards { .. })));
    }

    #[test]
    fn a_recording_that_stops_early_is_an_error_and_not_a_guess() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let record = run_game(
            &cards,
            vec![decks[0].clone(), decks[1].clone()],
            "replay-short",
            &mut random_pilots(2),
            arena_rules(TURN_LIMIT),
        )
        .expect("a random game finishes");

        let mut request = ReplayRequest::of(&record, &cards, TURN_LIMIT);
        request.decisions.truncate(3);
        assert!(matches!(replay(&cards, &request), Err(ReplayError::Game(_))));
    }
}
