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
use thiserror::Error;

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
///
/// The seed is not in here: every caller passed it in and already has it, and an
/// error that repeats one of its own arguments is an error that can disagree
/// with it.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum RunError {
    /// The engine refused something, or could not go on.
    #[error("the engine refused to go on: {0}")]
    Engine(#[from] EngineError),
    /// The game ran for [`MAX_ADVANCES`] calls without ending.
    #[error("still going on turn {turn} after {MAX_ADVANCES} calls")]
    Stuck {
        /// Which turn it got stuck on.
        turn: u32,
    },
    /// A watcher refused the state the engine had just produced.
    ///
    /// The runner does not know what a watcher checks — [`crate::fuzz`] owns the
    /// invariants — so what comes back is the sentence the watcher wrote.
    #[error("{0}")]
    Refused(String),
}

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

/// Somebody looking at every call the engine makes, who may refuse one.
///
/// A trait object rather than a generic parameter, because [`play`] takes it as
/// an `Option` and the `None` case has to have a type too — and because a
/// watcher is called once per decision, where one virtual call is nothing
/// against the invariants it is about to run.
pub type Watcher<'a> = &'a mut dyn FnMut(&Transition<'_>) -> Result<(), String>;

/// Where a game's answers come from.
///
/// The one thing that differs between playing a game and replaying one, so it is
/// the one thing [`play`] is parameterised by: everything else — the turn cap,
/// the event log, what counts as stuck — is the same loop, and a loop written
/// twice is a protocol change that has to land twice.
enum Answers<'a> {
    /// Ask the pilots, drawing from their own generator.
    ///
    /// Their own, not the game's: the game's generator is part of the state a
    /// replay restores, and a pilot reaching into it would make "the same
    /// decisions" depend on how many cards had been shuffled.
    Pilots(&'a mut [Box<dyn Pilot>], RngState),
    /// Read them off a recording, and refuse to improvise when it runs out.
    Recorded(std::slice::Iter<'a, RecordedDecision>),
}

impl Answers<'_> {
    /// Answer one question.
    fn next(
        &mut self,
        cards: &CardIndex,
        state: &GameState,
        request: &DecisionRequest,
    ) -> Result<RecordedDecision, RunError> {
        let player = request.player();
        match self {
            Self::Pilots(pilots, rng) => {
                let view = view_for(cards, state, player);
                let decision = for_seat(pilots, player).decide(request, &view, rng);
                Ok(RecordedDecision { player, decision })
            }
            Self::Recorded(recorded) => {
                let Some(answer) = recorded.next() else {
                    return Err(EngineError::MissingDecision {
                        expected: request.kind().to_owned(),
                    }
                    .into());
                };
                if answer.player != player {
                    return Err(RunError::Refused(format!(
                        "the recording answers for seat {}, but seat {} is being asked for a {}",
                        answer.player.0,
                        player.0,
                        request.kind()
                    )));
                }
                Ok(answer.clone())
            }
        }
    }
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
    let rng = RngState::from_seed(&format!("{seed}:pilots"));
    play(cards, decks, seed, Answers::Pilots(pilots, rng), rules, None).map(|it| it.0)
}

/// The same, with somebody looking at every state the engine produces.
///
/// The watcher is handed a [`Transition`] after each call and may refuse it,
/// which stops the game with [`RunError::Refused`]. This is how [`crate::fuzz`]
/// checks the engine's invariants without a second game loop — and the `before`
/// state is cloned only when a watcher is there to want it.
///
/// # Errors
///
/// As [`run_game`], plus [`RunError::Refused`] when the watcher refuses.
pub fn run_game_watching(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    pilots: &mut [Box<dyn Pilot>],
    rules: GameRules,
    watch: Watcher<'_>,
) -> Result<GameRecord, RunError> {
    let rng = RngState::from_seed(&format!("{seed}:pilots"));
    play(cards, decks, seed, Answers::Pilots(pilots, rng), rules, Some(watch)).map(|it| it.0)
}

/// Replay a recorded decision list, with nobody choosing anything.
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
) -> Result<(GameRecord, GameState), RunError> {
    play(cards, decks, seed, Answers::Recorded(decisions.iter()), rules, None)
}

/// The loop: ask whoever is pending, advance, write it down, repeat.
///
/// Hands back the record *and* the final state, because a replay wants to hash
/// the position the game ended in and a record does not carry one — putting a
/// whole `GameState` in every record would make a result file useless to read.
fn play(
    cards: &CardIndex,
    decks: Vec<DeckConfig>,
    seed: &str,
    mut answers: Answers<'_>,
    rules: GameRules,
    mut watch: Option<Watcher<'_>>,
) -> Result<(GameRecord, GameState), RunError> {
    let config =
        GameConfig { seed: seed.to_owned(), decks: decks.clone(), starting_player: None, rules };
    let mut state = new_game(cards, config);
    let mut decisions = Vec::new();
    let mut events = Vec::new();

    for _ in 0..MAX_ADVANCES {
        if state.is_over() {
            let record = GameRecord {
                seed: seed.to_owned(),
                decks,
                result: GameOutcome::of(&state),
                decisions,
                events,
            };
            return Ok((record, state));
        }
        let input = match state.pending.as_ref() {
            Some(pending) => {
                let request = pending.request.clone();
                Some(answers.next(cards, &state, &request)?)
            }
            None => None,
        };

        // Only a watcher needs the position the call started from, and cloning a
        // sixty-card game per decision is most of what an unwatched game costs.
        let before = watch.as_ref().map(|_| state.clone());
        let step = advance(cards, state, input.as_ref().map(|it| it.decision.clone()))?;
        if let (Some(watch), Some(before)) = (watch.as_mut(), before.as_ref()) {
            watch(&Transition {
                before,
                input: input.as_ref().map(|it| &it.decision),
                after: &step.state,
                events: &step.events,
            })
            .map_err(RunError::Refused)?;
        }

        decisions.extend(input);
        events.extend(step.events);
        state = step.state;
    }
    Err(RunError::Stuck { turn: state.turn.number })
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
