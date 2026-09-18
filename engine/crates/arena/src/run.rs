//! One game, played from the shuffle to the last state-based action.
//!
//! [`run_game`] is the loop everything native goes through: the fuzzer, the
//! golden replay and [`run_match`]. It owns no rules and makes no choices; it
//! asks whoever is pending, hands the answer to [`engine::advance`], and writes
//! down what happened.
//!
//! # A match is many of those, over every core
//!
//! [`run_match`] plays `games` games of two decks with seats alternating, one
//! rayon task each, and writes the directory a benchmark *is*: `game-<i>.json`
//! per game, `summary.json` over them and `support-report.json` saying what the
//! decks had to lose. Those are the shapes `packages/arena` writes — down to the
//! two-space JSON and the trailing newline — so `pnpm arena verify` reads a
//! directory this wrote, and the future viewer never learns two formats.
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

use std::fs;
use std::path::Path;
use std::time::Instant;

use engine::advance::{DeckConfig, GameConfig, advance, new_game};
use engine::decision::{Decision, DecisionRequest};
use engine::rng::RngState;
use engine::state::{CardIndex, GameEndReason, GameResult, GameRules, GameState, PlayerId};
use engine::{EngineError, GameEvent, view_for};
use rayon::prelude::{IntoParallelRefIterator, ParallelIterator};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::deck::{LoadedDeck, Stripped};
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

// --- a whole match, over every core ------------------------------------------

/// The turn a benchmark game is called a draw on when nobody says otherwise.
///
/// Not [`crate::fuzz::TURN_LIMIT`]'s 150: that is a *rules* bound, there so a
/// fuzz run terminates. A benchmark is measuring decks, thirty turns is past the
/// end of every real game, and a game that reaches it is a game neither deck
/// could win. `packages/arena`'s `DEFAULT_TURN_LIMIT` is the same number for the
/// same reason.
pub const MATCH_TURN_LIMIT: u32 = 30;

/// Which pilot flies a seat.
///
/// An enum rather than a `Box<dyn Pilot>` in the options, because a match builds
/// one pilot *per game* on whichever thread plays it: a trait object would have
/// to be `Send` and cloneable, and "how to make one" is the thing the caller
/// actually means.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PilotKind {
    /// [`crate::RandomPilot`]: picks out of what it was offered.
    Random,
    /// [`crate::GreedyPilot`]: curves out, attacks and blocks.
    Greedy,
}

impl PilotKind {
    /// A fresh pilot of this kind.
    #[must_use]
    pub fn build(self) -> Box<dyn Pilot> {
        match self {
            Self::Random => Box::new(crate::pilot::RandomPilot),
            Self::Greedy => Box::new(crate::greedy::GreedyPilot),
        }
    }

    /// What it is called in a result file and on the command line.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Random => "random",
            Self::Greedy => "greedy",
        }
    }
}

/// One side of a match: a deck, and the file it was read from.
///
/// The path is here because `support-report.json` names it — a report that says
/// a deck lost twenty cards is only actionable if it says *which file* to
/// compile the cards for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchDeck {
    /// The file the decklist was read from, as the caller spelled it.
    pub path: String,
    /// The deck, and what the card index took out of it.
    pub loaded: LoadedDeck,
}

/// How the games of one match are set up.
///
/// One struct rather than nine arguments, and the same dials
/// `packages/arena`'s `MatchOptions` carries, so the two runners can be read
/// side by side.
#[derive(Debug, Clone, Copy)]
pub struct MatchOptions<'a> {
    /// The deck the match is *about*; it plays `deck_b`.
    pub deck_a: &'a MatchDeck,
    /// The opponent.
    pub deck_b: &'a MatchDeck,
    /// Who flies the subject deck.
    pub pilot_a: PilotKind,
    /// Who flies the opponent.
    pub pilot_b: PilotKind,
    /// How many games to play.
    pub games: usize,
    /// The match seed; game `i` is played on [`crate::game_seed`] of it.
    pub seed: &'a str,
    /// How many games to play at once; clamped to at least one.
    pub threads: usize,
    /// The turn a game is a draw after.
    pub turn_limit: u32,
    /// Play even when a deck is not whole, and have the report say so.
    pub allow_partial: bool,
    /// Where `game-<i>.json`, `summary.json` and `support-report.json` go.
    pub out_dir: &'a Path,
}

/// What one match came to. `packages/arena`'s `MatchSummary`, field for field.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchSummary {
    /// The deck the match is about.
    pub deck: String,
    /// The deck it played against.
    pub opponent: String,
    /// The pilot that flew the subject deck.
    pub pilot: String,
    /// The pilot that flew the opponent.
    pub opponent_pilot: String,
    /// The match seed; every game seed follows from it.
    pub seed: String,
    /// How many games were played, whatever came of them.
    pub games: usize,
    /// Games the subject deck won.
    pub wins: usize,
    /// Games it lost.
    pub losses: usize,
    /// Games neither deck won, the turn limit included.
    pub draws: usize,
    /// Games that failed instead of finishing; see `failures`.
    pub failed: usize,
    /// Wins over games, draws **in** the denominator.
    pub win_rate: f64,
    /// Turns played: the mean over the games that finished, and the extremes.
    pub turns: TurnStats,
    /// Every decision both seats answered, in total.
    pub decisions: usize,
    /// What the match cost; always zero, since no native pilot can spend.
    pub cost_usd: f64,
    /// The same, per game.
    pub cost_per_game_usd: f64,
    /// Games a seat gave up in; a native pilot never does.
    pub pilot_errors: usize,
    /// The fingerprint of the cards every game was played with.
    pub cards_hash: String,
    /// The turn limit the games were played to.
    pub turn_limit: u32,
    /// Wall-clock time the match took, in seconds.
    pub seconds: f64,
    /// The games that failed, and why. Empty is the only good value.
    pub failures: Vec<MatchFailure>,
}

/// Turns played over a match.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnStats {
    /// The mean over the games that finished.
    pub mean: f64,
    /// The shortest game.
    pub min: u32,
    /// The longest.
    pub max: u32,
}

/// One game that did not finish, and what stopped it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchFailure {
    /// Which game of the match.
    pub game: usize,
    /// What went wrong, in one sentence.
    pub reason: String,
}

/// What a run had to drop to play, written as `support-report.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportReport {
    /// How many games were played.
    pub games: usize,
    /// Whether the run was allowed to play with incomplete decks.
    pub allow_partial: bool,
    /// Whether *both* decks are whole.
    pub runnable: bool,
    /// One entry per deck, in seat order.
    pub decks: Vec<DeckSupport>,
}

/// What one deck had to lose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckSupport {
    /// The deck's name.
    pub deck: String,
    /// The file it was read from.
    pub path: String,
    /// How many cards the engine was actually handed.
    pub cards: usize,
    /// Whether this deck is whole.
    pub runnable: bool,
    /// Every entry that did not make it, and why.
    pub stripped: Vec<Stripped>,
}

/// One game as a benchmark directory holds it: `game-<i>.json`.
///
/// A [`GameRecord`] plus the four fields a *file* needs and a record does not:
/// which cards the decisions were made against, what the draw limit was, who
/// flew each seat, and an empty pilot log. The first two make the file a replay
/// request — `{cardsHash, seed, decks, decisions, turnLimit}` is exactly
/// [`crate::ReplayRequest`] — which is why `pnpm arena verify` can be pointed
/// at a directory the Rust runner wrote. `packages/arena/src/record.ts` is the
/// same shape in TypeScript, and the field names here are camelCase to match it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameFile {
    /// The seed the shuffle, the coin flip and the pilots all follow from.
    pub seed: String,
    /// Which cards it was played with, as the engine fingerprints them.
    pub cards_hash: String,
    /// The turn the game was a draw after.
    pub turn_limit: u32,
    /// The decks, in seat order.
    pub decks: Vec<DeckConfig>,
    /// Who played each seat.
    pub agents: Vec<AgentReport>,
    /// How it ended.
    pub result: GameOutcome,
    /// Every answer given, in order.
    pub decisions: Vec<RecordedDecision>,
    /// Every event, in order.
    pub events: Vec<GameEvent>,
    /// Always empty: a native pilot asks no model, so there is nothing to log.
    pub pilot_log: Vec<serde_json::Value>,
}

/// What one pilot did in one game, and what it cost.
///
/// The costs are zero and the concession is `null` for every native pilot; they
/// are written anyway because the viewer and the analysis read one shape for
/// both arenas, and a missing field is a special case in every reader.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentReport {
    /// What the seat is called: `greedy`, `random`.
    pub name: String,
    /// Which seat it sat in for this game.
    pub player: PlayerId,
    /// How many questions the engine asked it.
    pub decisions: usize,
    /// What it spent, in dollars.
    pub cost_usd: f64,
    /// How many model calls were billed for.
    pub calls: usize,
    /// Why the seat gave up, when it did.
    pub concession: Option<String>,
}

/// A match that could not be played, or could not be written down.
#[derive(Debug, Error)]
pub enum MatchError {
    /// Fewer than one game was asked for.
    #[error("a match needs at least one game, not {0}")]
    NoGames(usize),
    /// A deck is not whole and `--allow-partial` was not given.
    #[error(
        "these decks are not whole, so a win rate against them would not mean what it says:\n{0}\n\
         compile the missing cards, or pass --allow-partial to run anyway and have the report say so"
    )]
    PartialDeck(String),
    /// A file could not be written.
    #[error("{path}: {reason}")]
    Write {
        /// What could not be written.
        path: String,
        /// Why not.
        reason: String,
    },
}

/// Which seat the subject deck takes in game `index`.
///
/// Alternating in pairs — games 0 and 1 in seat zero, 2 and 3 in seat one — so
/// that over any even number of games each deck sat in each seat the same number
/// of times. Seat zero is not neutral: it is asked for its mulligan first, it is
/// listed first, and it skips its first draw (CR 103.7a). Who is *on the play*
/// is not forced: `new_game` flips for it from the seed, because a
/// `startingPlayer` is not part of a replay request and a game that forced the
/// die would be a game nobody could play back. `packages/arena`'s `seatOf` is
/// this function, and its docs are where the argument lives in full.
#[must_use]
#[expect(clippy::cast_possible_truncation, reason = "what `% 2` leaves is 0 or 1")]
pub const fn seat_of(index: usize) -> PlayerId {
    PlayerId(((index / 2) % 2) as u8)
}

/// Play a whole match and write it down.
///
/// `games` games of `deck_a` against `deck_b`, seats alternating, each game on
/// its own seed and each one written to `game-<i>.json` as it finishes, with
/// `summary.json` and `support-report.json` beside them.
///
/// # Parallelism, and why the output does not depend on it
///
/// The games go over rayon, which is safe by construction here: a game owns its
/// own `GameState` and its own pilots, and the only thing the workers share is
/// the [`CardIndex`], which is immutable. Nothing else crosses a thread — the
/// per-game seed is derived from the index rather than drawn, and the greedy
/// pilot never touches a generator — so game `i` is the same game whatever
/// thread plays it, the summary is folded from an ordered `Vec`, and
/// `--threads 1` reproduces a run byte for byte apart from `seconds`.
///
/// # Errors
///
/// [`MatchError::NoGames`] for an empty match, [`MatchError::PartialDeck`] when
/// a deck is not whole and `allow_partial` is not set, and
/// [`MatchError::Write`] if the output directory cannot be written. A game that
/// the *engine* refuses is not an error: it is one line in `failures` and the
/// rest of the match is still worth playing.
pub fn run_match(
    cards: &CardIndex,
    options: &MatchOptions<'_>,
) -> Result<MatchSummary, MatchError> {
    if options.games == 0 {
        return Err(MatchError::NoGames(options.games));
    }
    let decks = [options.deck_a, options.deck_b];
    if !options.allow_partial
        && let Some(problem) = not_whole(&decks)
    {
        return Err(MatchError::PartialDeck(problem));
    }

    fs::create_dir_all(options.out_dir).map_err(|error| MatchError::Write {
        path: options.out_dir.display().to_string(),
        reason: error.to_string(),
    })?;
    write_json(&options.out_dir.join("support-report.json"), &support_report(options, &decks))?;

    let started = Instant::now();
    let cards_hash = crate::cards::cards_hash(cards);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(options.threads.max(1))
        .build()
        .map_err(|error| MatchError::Write {
            path: options.out_dir.display().to_string(),
            reason: error.to_string(),
        })?;
    // `collect` over an indexed parallel iterator keeps the index order, so the
    // summary is folded in game order however the work was spread.
    let indices: Vec<usize> = (0..options.games).collect();
    let played: Vec<Result<GameOutline, MatchError>> = pool.install(|| {
        indices
            .par_iter()
            .map(|index| play_and_write(cards, options, *index, &cards_hash))
            .collect()
    });

    let mut outlines = Vec::new();
    for game in played {
        outlines.push(game?);
    }
    let summary = summarise(options, &cards_hash, &outlines, started.elapsed().as_secs_f64());
    write_json(&options.out_dir.join("summary.json"), &summary)?;
    Ok(summary)
}

/// What one game of a match came to, for the summary.
///
/// Deliberately not the [`GameRecord`]: a thousand games hold a few hundred
/// megabytes of events between them, and the file on disk is where those belong.
#[derive(Debug, Clone, PartialEq, Eq)]
struct GameOutline {
    /// Which seat the subject deck sat in.
    seat_a: PlayerId,
    /// How it ended, when it did.
    result: Option<GameOutcome>,
    /// How many decisions both seats answered between them.
    decisions: usize,
    /// Why it did not, when it did not.
    failure: Option<String>,
}

/// Play game `index` and write its file.
fn play_and_write(
    cards: &CardIndex,
    options: &MatchOptions<'_>,
    index: usize,
    cards_hash: &str,
) -> Result<GameOutline, MatchError> {
    let seat_a = seat_of(index);
    let subject_first = seat_a == PlayerId(0);
    let seed =
        format!("{:016x}", crate::game_seed(engine::rng::hash_seed(options.seed), index as u64));
    let (first, second) = if subject_first {
        (options.deck_a, options.deck_b)
    } else {
        (options.deck_b, options.deck_a)
    };
    let (first_pilot, second_pilot) = if subject_first {
        (options.pilot_a, options.pilot_b)
    } else {
        (options.pilot_b, options.pilot_a)
    };
    let mut pilots = vec![first_pilot.build(), second_pilot.build()];

    let played = run_game(
        cards,
        vec![first.loaded.deck.clone(), second.loaded.deck.clone()],
        &seed,
        &mut pilots,
        arena_rules(options.turn_limit),
    );
    let record = match played {
        Ok(record) => record,
        Err(error) => {
            return Ok(GameOutline {
                seat_a,
                result: None,
                decisions: 0,
                failure: Some(error.to_string()),
            });
        }
    };

    let outline = GameOutline {
        seat_a,
        result: Some(record.result.clone()),
        decisions: record.decisions.len(),
        failure: None,
    };
    let names = [first_pilot.name(), second_pilot.name()];
    write_json(
        &options.out_dir.join(format!("game-{index}.json")),
        &game_file(&record, cards_hash, options.turn_limit, names),
    )?;
    Ok(outline)
}

/// One finished game, in the shape a benchmark directory holds.
fn game_file(
    record: &GameRecord,
    cards_hash: &str,
    turn_limit: u32,
    pilots: [&str; 2],
) -> GameFile {
    let agents = pilots
        .iter()
        .enumerate()
        .map(|(seat, name)| {
            let player = PlayerId(u8::try_from(seat).unwrap_or(0));
            AgentReport {
                name: (*name).to_owned(),
                player,
                decisions: record.decisions.iter().filter(|it| it.player == player).count(),
                cost_usd: 0.0,
                calls: 0,
                concession: None,
            }
        })
        .collect();
    GameFile {
        seed: record.seed.clone(),
        cards_hash: cards_hash.to_owned(),
        turn_limit,
        decks: record.decks.clone(),
        agents,
        result: record.result.clone(),
        decisions: record.decisions.clone(),
        events: record.events.clone(),
        pilot_log: Vec::new(),
    }
}

/// Count the match.
///
/// "Did we win?" is a question about a *deck*, so the seat the subject sat in
/// comes off the game rather than being assumed, and draws stay in the
/// denominator of the win rate: a turn-limit draw is a game the deck did not
/// win, and dropping those would make the rate go up when the games go worse.
fn summarise(
    options: &MatchOptions<'_>,
    cards_hash: &str,
    outlines: &[GameOutline],
    seconds: f64,
) -> MatchSummary {
    let finished: Vec<&GameOutline> = outlines.iter().filter(|it| it.result.is_some()).collect();
    let wins = finished
        .iter()
        .filter(|it| it.result.as_ref().and_then(|it| it.winner) == Some(it.seat_a))
        .count();
    let losses = finished
        .iter()
        .filter(|it| {
            it.result
                .as_ref()
                .and_then(|result| result.winner)
                .is_some_and(|winner| winner != it.seat_a)
        })
        .count();
    let turns: Vec<u32> =
        finished.iter().filter_map(|it| it.result.as_ref().map(|result| result.turns)).collect();
    let failures: Vec<MatchFailure> = outlines
        .iter()
        .enumerate()
        .filter_map(|(game, outline)| {
            outline.failure.as_ref().map(|reason| MatchFailure { game, reason: reason.clone() })
        })
        .collect();

    let games = outlines.len();
    MatchSummary {
        deck: options.deck_a.loaded.deck.name.clone(),
        opponent: options.deck_b.loaded.deck.name.clone(),
        pilot: options.pilot_a.name().to_owned(),
        opponent_pilot: options.pilot_b.name().to_owned(),
        seed: options.seed.to_owned(),
        games,
        wins,
        losses,
        draws: finished.len() - wins - losses,
        failed: failures.len(),
        win_rate: ratio(wins, games),
        turns: TurnStats {
            mean: ratio(turns.iter().map(|it| *it as usize).sum(), turns.len()),
            min: turns.iter().copied().min().unwrap_or(0),
            max: turns.iter().copied().max().unwrap_or(0),
        },
        decisions: outlines.iter().map(|it| it.decisions).sum(),
        cost_usd: 0.0,
        cost_per_game_usd: 0.0,
        pilot_errors: 0,
        cards_hash: cards_hash.to_owned(),
        turn_limit: options.turn_limit,
        seconds,
        failures,
    }
}

/// `part / whole`, and zero rather than a `NaN` when there is no whole.
#[expect(clippy::cast_precision_loss, reason = "a match is thousands of games, not 2^53")]
fn ratio(part: usize, whole: usize) -> f64 {
    if whole == 0 { 0.0 } else { part as f64 / whole as f64 }
}

/// What the decks had to lose, for the file written beside the games.
fn support_report(options: &MatchOptions<'_>, decks: &[&MatchDeck; 2]) -> SupportReport {
    SupportReport {
        games: options.games,
        allow_partial: options.allow_partial,
        runnable: decks.iter().all(|it| it.loaded.is_whole()),
        decks: decks
            .iter()
            .map(|it| DeckSupport {
                deck: it.loaded.deck.name.clone(),
                path: it.path.clone(),
                cards: it.loaded.deck.cards.len(),
                runnable: it.loaded.is_whole(),
                stripped: it.loaded.stripped.clone(),
            })
            .collect(),
    }
}

/// The decks that are not whole, listed, or `None` when both are.
fn not_whole(decks: &[&MatchDeck; 2]) -> Option<String> {
    let lines: Vec<String> = decks
        .iter()
        .filter(|it| !it.loaded.is_whole())
        .map(|it| {
            let dropped: Vec<String> = it
                .loaded
                .stripped
                .iter()
                .map(|entry| format!("{} ×{} ({:?})", entry.name, entry.count, entry.reason))
                .collect();
            format!(
                "  {}: {} cards, lost {}",
                it.loaded.deck.name,
                it.loaded.deck.cards.len(),
                dropped.join(", ")
            )
        })
        .collect();
    if lines.is_empty() { None } else { Some(lines.join("\n")) }
}

/// Write one value as the two-space JSON the rest of `data/` is written in.
///
/// The same bytes `packages/arena`'s `writeJson` produces, trailing newline
/// included, so a directory written by either runner diffs against the other.
fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), MatchError> {
    let problem = |reason: String| MatchError::Write { path: path.display().to_string(), reason };
    let json = serde_json::to_string_pretty(value).map_err(|error| problem(error.to_string()))?;
    fs::write(path, json + "\n").map_err(|error| problem(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::{
        MATCH_TURN_LIMIT, MatchDeck, MatchOptions, MatchSummary, PilotKind, arena_rules, run_game,
        run_match, seat_of,
    };
    use crate::cards::{cards_hash, fixtures};
    use crate::deck::{LoadedDeck, fixture_decks};
    use crate::pilot::random_pilots;
    use crate::replay::{ReplayRequest, replay};
    use engine::advance::DeckConfig;
    use engine::state::{CardIndex, PlayerId};
    use std::path::{Path, PathBuf};

    /// A fixture deck as a match side: whole, and from no file in particular.
    fn side(deck: &DeckConfig) -> MatchDeck {
        MatchDeck {
            path: format!("fixtures/{}.json", deck.name),
            loaded: LoadedDeck { deck: deck.clone(), stripped: Vec::new() },
        }
    }

    /// An empty directory of our own, named after the test that wanted it.
    fn scratch(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mtg-lab-{}-{label}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// Play a match of `games` greedy games into `dir`, on `threads` threads.
    fn match_of(
        cards: &CardIndex,
        decks: &[MatchDeck],
        games: usize,
        threads: usize,
        dir: &Path,
    ) -> MatchSummary {
        run_match(
            cards,
            &MatchOptions {
                deck_a: &decks[0],
                deck_b: &decks[1],
                pilot_a: PilotKind::Greedy,
                pilot_b: PilotKind::Greedy,
                games,
                seed: "match-test",
                threads,
                turn_limit: MATCH_TURN_LIMIT,
                allow_partial: false,
                out_dir: dir,
            },
        )
        .expect("a match of whole fixture decks runs")
    }

    #[test]
    fn seats_alternate_in_pairs_so_neither_deck_lives_in_one() {
        let seats: Vec<u8> = (0..8).map(|it| seat_of(it).0).collect();
        assert_eq!(seats, [0, 0, 1, 1, 0, 0, 1, 1]);
    }

    #[test]
    fn a_match_writes_a_file_per_game_that_replays_to_the_same_game() {
        let cards = fixtures().expect("the fixtures load");
        let decks: Vec<MatchDeck> = fixture_decks(&cards).iter().take(2).map(side).collect();
        let dir = scratch("replayable");
        let summary = match_of(&cards, &decks, 8, 4, &dir);

        assert_eq!(summary.games, 8);
        assert_eq!(summary.failed, 0, "{:?}", summary.failures);
        assert_eq!(summary.wins + summary.losses + summary.draws, 8);
        assert!((summary.win_rate - super::ratio(summary.wins, 8)).abs() < f64::EPSILON);
        assert_eq!(summary.cards_hash, cards_hash(&cards));
        assert!(summary.turns.min <= summary.turns.max);
        assert!(summary.decisions > 0);

        for game in 0..8 {
            let path = dir.join(format!("game-{game}.json"));
            let source = std::fs::read_to_string(&path).expect("every game was written");
            // The file is a replay request as well as a result: serde takes the
            // five fields it names and ignores `agents`, `events` and the rest.
            let request: ReplayRequest =
                serde_json::from_str(&source).expect("a game file is a replay request");
            let replayed = replay(&cards, &request).expect("the recording replays");

            let written: serde_json::Value =
                serde_json::from_str(&source).expect("a game file is JSON");
            assert_eq!(
                serde_json::to_value(&replayed.result).expect("an outcome is JSON"),
                written["result"],
                "game {game} did not replay to what the file says"
            );
            assert_eq!(replayed.event_count, written["events"].as_array().map_or(0, Vec::len));
        }
    }

    #[test]
    fn a_game_file_is_the_shape_the_typescript_arena_writes() {
        let cards = fixtures().expect("the fixtures load");
        let decks: Vec<MatchDeck> = fixture_decks(&cards).iter().take(2).map(side).collect();
        let dir = scratch("shape");
        match_of(&cards, &decks, 2, 1, &dir);

        let source = std::fs::read_to_string(dir.join("game-0.json")).expect("game 0 was written");
        let game: serde_json::Value = serde_json::from_str(&source).expect("it is JSON");
        // `packages/arena/src/record.ts`, field for field.
        for field in
            ["seed", "cardsHash", "turnLimit", "decks", "agents", "result", "decisions", "events"]
        {
            assert!(game.get(field).is_some(), "a game file has no `{field}`: {game:#}");
        }
        assert_eq!(game["pilotLog"].as_array().map(Vec::len), Some(0));
        assert_eq!(game["agents"][0]["name"], "greedy");
        assert_eq!(game["agents"][1]["player"], 1);
        assert_eq!(game["agents"][0]["concession"], serde_json::Value::Null);
        for field in ["winner", "reason", "turns", "finalLife"] {
            assert!(game["result"].get(field).is_some(), "an outcome has no `{field}`");
        }

        let summary: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("summary.json")).expect("a summary"),
        )
        .expect("it is JSON");
        // `packages/arena/src/summary.ts`.
        for field in [
            "deck",
            "opponent",
            "pilot",
            "opponentPilot",
            "seed",
            "games",
            "wins",
            "losses",
            "draws",
            "failed",
            "winRate",
            "turns",
            "decisions",
            "costUsd",
            "costPerGameUsd",
            "pilotErrors",
            "cardsHash",
            "turnLimit",
            "seconds",
            "failures",
        ] {
            assert!(summary.get(field).is_some(), "a summary has no `{field}`: {summary:#}");
        }

        let report: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("support-report.json")).expect("a support report"),
        )
        .expect("it is JSON");
        // `packages/arena/src/deck.ts`'s `SupportReport`.
        for field in ["games", "allowPartial", "runnable", "decks"] {
            assert!(report.get(field).is_some(), "a support report has no `{field}`");
        }
        assert_eq!(report["runnable"], true);
        assert_eq!(report["decks"][0]["cards"], 60);
        assert_eq!(report["decks"][1]["stripped"].as_array().map(Vec::len), Some(0));
    }

    #[test]
    fn the_same_match_on_one_thread_and_on_four_is_the_same_match() {
        let cards = fixtures().expect("the fixtures load");
        let decks: Vec<MatchDeck> = fixture_decks(&cards).iter().take(2).map(side).collect();
        let (one, four) = (scratch("threads-1"), scratch("threads-4"));
        let alone = match_of(&cards, &decks, 8, 1, &one);
        let together = match_of(&cards, &decks, 8, 4, &four);

        for game in 0..8 {
            let name = format!("game-{game}.json");
            assert_eq!(
                std::fs::read_to_string(one.join(&name)).expect("a game file"),
                std::fs::read_to_string(four.join(&name)).expect("a game file"),
                "{name} depends on how many threads played the match"
            );
        }
        // Everything but the clock: a run on four threads finishes sooner, and
        // that is the only thing about it that may differ.
        assert_eq!(
            MatchSummary { seconds: 0.0, ..alone },
            MatchSummary { seconds: 0.0, ..together }
        );
    }

    #[test]
    fn a_partial_deck_is_refused_unless_the_caller_says_otherwise() {
        let cards = fixtures().expect("the fixtures load");
        let mut decks: Vec<MatchDeck> = fixture_decks(&cards).iter().take(2).map(side).collect();
        decks[1].loaded.stripped.push(crate::deck::Stripped {
            count: 4,
            name: "Llanowar Elves".to_owned(),
            reason: crate::deck::StripReason::NotCompiled,
        });
        let dir = scratch("partial");
        let options = MatchOptions {
            deck_a: &decks[0],
            deck_b: &decks[1],
            pilot_a: PilotKind::Greedy,
            pilot_b: PilotKind::Random,
            games: 2,
            seed: "partial",
            threads: 2,
            turn_limit: MATCH_TURN_LIMIT,
            allow_partial: false,
            out_dir: &dir,
        };
        let refused = run_match(&cards, &options).expect_err("a stripped deck is refused");
        assert!(refused.to_string().contains("Llanowar Elves"), "{refused}");

        let summary = run_match(&cards, &MatchOptions { allow_partial: true, ..options })
            .expect("--allow-partial plays it anyway");
        assert_eq!(summary.games, 2);
        assert_eq!(summary.pilot, "greedy");
        assert_eq!(summary.opponent_pilot, "random");
        let report: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(dir.join("support-report.json")).expect("a support report"),
        )
        .expect("it is JSON");
        assert_eq!(report["runnable"], false);
        assert_eq!(report["allowPartial"], true);
        assert_eq!(report["decks"][1]["stripped"][0]["name"], "Llanowar Elves");
    }

    #[test]
    fn a_match_of_no_games_is_a_refusal_rather_than_an_empty_summary() {
        let cards = CardIndex::new();
        let decks = [
            side(&DeckConfig { name: "one".to_owned(), cards: Vec::new() }),
            side(&DeckConfig { name: "two".to_owned(), cards: Vec::new() }),
        ];
        let dir = scratch("no-games");
        let refused = run_match(
            &cards,
            &MatchOptions {
                deck_a: &decks[0],
                deck_b: &decks[1],
                pilot_a: PilotKind::Greedy,
                pilot_b: PilotKind::Greedy,
                games: 0,
                seed: "none",
                threads: 1,
                turn_limit: MATCH_TURN_LIMIT,
                allow_partial: true,
                out_dir: &dir,
            },
        )
        .expect_err("a match needs a game");
        assert!(refused.to_string().contains("at least one game"), "{refused}");
        assert_eq!(PlayerId(0), seat_of(0));
    }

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
