//! One game, played from the shuffle to the last state-based action.
//!
//! [`run_game`] is the loop everything native goes through: the fuzzer, the
//! golden replay, and — when MTG-35 lands — the rayon match runner. It owns no
//! rules and makes no choices; it asks whoever is pending, hands the answer to
//! [`engine::advance`], and writes down what happened.
//!
//! # What a [`GameRecord`] is for
//!
//! `{ seed, decks, result, decisions, events }` — the shape `docs/plan.md` gives
//! both arenas, so the viewer and the analysis code are shared. The important
//! field is `decisions`: seed plus decks plus decisions **is** the game, so a
//! record replays exactly (see [`crate::replay`]) and a failing fuzz seed can be
//! handed to somebody as a file rather than as a story.
//!
//! # Rust idiom this module leans on: moving the state through the loop
//!
//! `advance` takes the `GameState` by value and hands a new one back, so the
//! loop is `state = advance(cards, state, input)?.state` and there is no second
//! version of the game anywhere. The one place a copy is made is
//! [`run_game_watching`], where the watcher wants the *before* as well — and it
//! pays for that clone only when somebody is actually watching.

use engine::advance::{DeckConfig, GameConfig, advance, new_game};
use engine::decision::{Decision, DecisionRequest};
use engine::rng::RngState;
use engine::state::{CardIndex, GameEndReason, GameResult, GameRules, GameState, PlayerId};
use engine::{EngineError, GameEvent, view_for};
use serde::{Deserialize, Serialize};

use crate::pilot::{Pilot, for_seat};

/// How many calls to `advance` one game may take before it is called stuck.
///
/// A game that reaches the turn limit takes a few thousand; a hundred thousand
/// is far enough away to be a real bug and near enough to fail in a second. The
/// alternative is a fuzz run that hangs, which nobody debugs.
pub const MAX_ADVANCES: usize = 100_000;

/// Everything one game was.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    /// The seed the shuffle, the coin flip and the pilots all follow from.
    pub seed: String,
    /// The decks, in seat order.
    pub decks: Vec<DeckConfig>,
    /// How it ended.
    pub result: GameOutcome,
    /// Every answer given, in order: this is what makes the record replayable.
    pub decisions: Vec<RecordedDecision>,
    /// Every event, in order.
    pub events: Vec<GameEvent>,
}

/// How a game ended, in the shape both arenas write.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameOutcome {
    /// Who won; `None` for a draw, the turn limit included.
    pub winner: Option<PlayerId>,
    /// Why it ended.
    pub reason: GameEndReason,
    /// The last turn number played.
    pub turns: u32,
    /// Life totals at the end, in seat order.
    pub final_life: Vec<i32>,
}

impl GameOutcome {
    /// Read the outcome off a finished game.
    ///
    /// # Panics
    ///
    /// If the game has not finished. Every caller here checks `is_over` first.
    #[must_use]
    pub fn of(state: &GameState) -> Self {
        let result = state.result.clone().expect("the game has ended");
        let (winner, reason) = match result {
            GameResult::Winner { player, reason } => (Some(player), reason),
            GameResult::Draw { reason } => (None, reason),
        };
        Self {
            winner,
            reason,
            turns: state.turn.number,
            final_life: state.players.iter().map(|it| it.life).collect(),
        }
    }
}

/// One answer, and who gave it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedDecision {
    /// Whose answer it was.
    pub player: PlayerId,
    /// What they answered.
    pub decision: Decision,
}

/// A game that did not finish.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunError {
    /// The engine refused something, or could not go on.
    Engine {
        /// The seed, so the game can be reproduced.
        seed: String,
        /// What the engine said.
        error: EngineError,
    },
    /// The game ran for [`MAX_ADVANCES`] calls without ending.
    Stuck {
        /// The seed, so the game can be reproduced.
        seed: String,
        /// Which turn it got stuck on.
        turn: u32,
    },
    /// A watcher refused the state the engine had just produced.
    Invariant {
        /// The seed, so the game can be reproduced.
        seed: String,
        /// Which invariant, and what it saw.
        problem: String,
    },
}

impl RunError {
    /// The seed of the game that failed.
    #[must_use]
    pub fn seed(&self) -> &str {
        match self {
            Self::Engine { seed, .. } | Self::Stuck { seed, .. } | Self::Invariant { seed, .. } => {
                seed
            }
        }
    }
}

impl std::fmt::Display for RunError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Engine { seed, error } => write!(formatter, "seed `{seed}`: {error}"),
            Self::Stuck { seed, turn } => {
                write!(
                    formatter,
                    "seed `{seed}`: still going on turn {turn} after {MAX_ADVANCES} calls"
                )
            }
            Self::Invariant { seed, problem } => write!(formatter, "seed `{seed}`: {problem}"),
        }
    }
}

impl std::error::Error for RunError {}

/// One call to [`engine::advance`], from both sides.
///
/// What a watcher is shown: the game before, the answer that went in, and the
/// game and events that came out. Everything the invariants in [`crate::fuzz`]
/// check is one of those four.
#[derive(Debug, Clone, Copy)]
pub struct Transition<'a> {
    /// The game as it was before the call.
    pub before: &'a GameState,
    /// The answer that went in, if any.
    pub input: Option<&'a Decision>,
    /// The game as it is now.
    pub after: &'a GameState,
    /// What happened during the call.
    pub events: &'a [GameEvent],
}

/// The dials a native run plays with.
///
/// A turn limit is not optional here: a fuzz run must terminate, and a
/// turn-limit draw is a legal result (CR has no such rule; the benchmark does,
/// and `GameEndReason::TurnLimit` says so out loud).
#[must_use]
pub fn arena_rules(turn_limit: u32) -> GameRules {
    GameRules { turn_limit: Some(turn_limit), ..GameRules::default() }
}

/// Play one game and write down what happened.
///
/// # Errors
///
/// [`RunError`] if the engine refuses a decision, cannot go on, or the game does
/// not finish within [`MAX_ADVANCES`] calls.
pub fn run_game(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    pilots: &mut [Box<dyn Pilot>],
    rules: GameRules,
) -> Result<GameRecord, RunError> {
    run_game_watching(cards, decks, seed, pilots, rules, |_| Ok(()))
}

/// The same, with somebody looking at every state the engine produces.
///
/// The watcher is handed a [`Transition`] after each call and may refuse it,
/// which stops the game with [`RunError::Invariant`]. This is how
/// [`crate::fuzz`] checks the engine's invariants without a second game loop —
/// and why the `before` state is cloned only here.
///
/// # Errors
///
/// As [`run_game`], plus [`RunError::Invariant`] when the watcher refuses.
pub fn run_game_watching(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    pilots: &mut [Box<dyn Pilot>],
    rules: GameRules,
    mut watch: impl FnMut(&Transition<'_>) -> Result<(), String>,
) -> Result<GameRecord, RunError> {
    let config =
        GameConfig { seed: seed.to_owned(), decks: decks.clone(), starting_player: None, rules };
    let mut state = new_game(cards, config);
    // The pilots draw from their own generator, not the game's: the game's is
    // part of the state a replay restores, and a pilot reaching into it would
    // make "the same decisions" depend on how many cards were shuffled.
    let mut rng = RngState::from_seed(&format!("{seed}:pilots"));
    let mut decisions = Vec::new();
    let mut events = Vec::new();

    for _ in 0..MAX_ADVANCES {
        if state.is_over() {
            return Ok(GameRecord {
                seed: seed.to_owned(),
                decks,
                result: GameOutcome::of(&state),
                decisions,
                events,
            });
        }
        let input = state.pending.as_ref().map(|pending| {
            let request = pending.request.clone();
            let player = request.player();
            let view = view_for(cards, &state, player);
            let decision = for_seat(pilots, player).decide(&request, &view, &mut rng);
            RecordedDecision { player, decision }
        });

        let before = state.clone();
        let answer = input.as_ref().map(|it| it.decision.clone());
        let step = advance(cards, state, answer)
            .map_err(|error| RunError::Engine { seed: seed.to_owned(), error })?;
        watch(&Transition {
            before: &before,
            input: input.as_ref().map(|it| &it.decision),
            after: &step.state,
            events: &step.events,
        })
        .map_err(|problem| RunError::Invariant { seed: seed.to_owned(), problem })?;

        decisions.extend(input);
        events.extend(step.events);
        state = step.state;
    }
    Err(RunError::Stuck { seed: seed.to_owned(), turn: state.turn.number })
}

/// Replay a recorded decision list, with nobody choosing anything.
///
/// The counterpart of [`run_game`]: the answers come off a list instead of out
/// of a pilot, and running out of them before the game ends is an error rather
/// than something to improvise around. [`crate::replay`] is what calls it.
///
/// # Errors
///
/// As [`run_game`], plus [`RunError::Engine`] carrying
/// [`EngineError::MissingDecision`] if the recording ends first.
pub(crate) fn replay_decisions(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    decisions: &[RecordedDecision],
    rules: GameRules,
) -> Result<(GameState, usize), RunError> {
    let config = GameConfig { seed: seed.to_owned(), decks, starting_player: None, rules };
    let mut state = new_game(cards, config);
    let mut answers = decisions.iter();
    let mut event_count = 0;

    for _ in 0..MAX_ADVANCES {
        if state.is_over() {
            return Ok((state, event_count));
        }
        let input = match &state.pending {
            Some(pending) => next_answer(seed, &pending.request, answers.next())?,
            None => None,
        };
        let step = advance(cards, state, input)
            .map_err(|error| RunError::Engine { seed: seed.to_owned(), error })?;
        event_count += step.events.len();
        state = step.state;
    }
    Err(RunError::Stuck { seed: seed.to_owned(), turn: state.turn.number })
}

/// The next recorded answer, checked against the question it is supposed to answer.
fn next_answer(
    seed: &str,
    request: &DecisionRequest,
    recorded: Option<&RecordedDecision>,
) -> Result<Option<Decision>, RunError> {
    let Some(recorded) = recorded else {
        return Err(RunError::Engine {
            seed: seed.to_owned(),
            error: EngineError::MissingDecision { expected: request.kind().to_owned() },
        });
    };
    if recorded.player != request.player() {
        return Err(RunError::Invariant {
            seed: seed.to_owned(),
            problem: format!(
                "the recording answers for seat {}, but seat {} is being asked for a {}",
                recorded.player.0,
                request.player().0,
                request.kind()
            ),
        });
    }
    Ok(Some(recorded.decision.clone()))
}

#[cfg(test)]
mod tests {
    use super::{arena_rules, run_game};
    use crate::cards::fixtures;
    use crate::deck::fixture_decks;
    use crate::pilot::random_pilots;

    #[test]
    fn a_random_game_finishes_and_writes_itself_down() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let record = run_game(
            &cards,
            vec![decks[0].clone(), decks[1].clone()],
            "run-test",
            &mut random_pilots(2),
            arena_rules(30),
        )
        .expect("a random game finishes");

        assert!(record.result.turns > 0);
        assert!(!record.decisions.is_empty());
        assert!(!record.events.is_empty());
        assert_eq!(record.decks.len(), 2);
    }

    #[test]
    fn the_same_seed_plays_the_same_game() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let play = |seed: &str| {
            run_game(
                &cards,
                vec![decks[0].clone(), decks[1].clone()],
                seed,
                &mut random_pilots(2),
                arena_rules(30),
            )
            .expect("a random game finishes")
        };

        assert_eq!(play("same"), play("same"));
        assert_ne!(play("same").decisions, play("other").decisions);
    }
}
