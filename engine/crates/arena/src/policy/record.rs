//! The dataset: native games, written down one question at a time.
//!
//! [`record`] plays games with a teacher pilot in one or both seats and, at
//! every request the teacher answers, splits the request into the same
//! questions [`PolicyPilot`](crate::policy::PolicyPilot) asks and writes each
//! one down with the option the teacher took. A question with one option is
//! not written: there was nothing to choose.
//!
//! # The files
//!
//! `dataset.json` says what the records are (feature layout, dimensions, who
//! taught, how many games and records); `records.bin` is the records, one after
//! another, little-endian:
//!
//! | Bytes | Field |
//! | --- | --- |
//! | 4 | `u32` game index, so a held-out split can keep whole games apart |
//! | 1 | `u8` question kind, [`QuestionKind::index`] |
//! | 1 | `u8` seat |
//! | 1 | `i8` how the game ended for that seat: 1 won, 0 drew, −1 lost |
//! | 1 | padding, zero |
//! | 2 | `u16` how many options, `n` |
//! | 2 | `u16` which one the teacher took |
//! | 4 × `STATE_DIM` | the state vector, `f32` |
//! | 4 × `n` × `OPTION_DIM` | the option rows, `f32` |
//!
//! Binary rather than JSON because a few thousand games are hundreds of
//! thousands of records and JSON would be ten times the size; the layout is
//! simple enough that `training/` reads it with `numpy` in a dozen lines.
//!
//! # Rust idiom this module leans on: shared ownership inside one thread
//!
//! The runner owns the pilots (`&mut [Box<dyn Pilot>]`), so the recorder cannot
//! hand its records back through them. It keeps them in an `Rc<RefCell<…>>`
//! instead: the pilot and the function that built it each hold an `Rc`, the
//! pilot borrows mutably to push, and the builder reads after the game. `Rc`
//! and not `Arc`, because one game lives on one thread from start to finish.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Instant;

use engine::advance::DeckConfig;
use engine::decision::{Decision, DecisionRequest, MulliganRequest, PriorityRequest};
use engine::rng::RngState;
use engine::state::{CardIndex, PlayerId};
use engine::view::PlayerView;
use rayon::prelude::{IntoParallelIterator, ParallelIterator};
use serde::Serialize;

use crate::fuzz::deck_pairs;
use crate::pilot::Pilot;
use crate::policy::features::{
    Board, CardTable, FEATURE_VERSION, OPTION_DIM, QuestionKind, STATE_DIM, attack_rows,
    block_rows, facing_lethal, mulligan_rows, priority_rows, target_rows,
};
use crate::run::{MatchError, PilotKind, arena_rules, run_game, seat_of};

/// One question, encoded, and the option the teacher took.
#[derive(Debug, Clone, PartialEq)]
pub struct Sample {
    /// What was asked.
    pub kind: QuestionKind,
    /// The state vector, [`STATE_DIM`] long.
    pub state: Vec<f32>,
    /// One row per option, each [`OPTION_DIM`] long.
    pub options: Vec<Vec<f32>>,
    /// The index of the row the teacher took.
    pub chosen: usize,
}

/// Split one answered request into the questions the policy asks.
///
/// The same splitting [`PolicyPilot`](crate::policy::PolicyPilot) does when it
/// answers, so a record is a question the student will be asked in exactly
/// that shape. Requests the policy leaves to greedy produce nothing.
#[must_use]
pub fn samples(
    table: &CardTable,
    request: &DecisionRequest,
    view: &PlayerView,
    answer: &Decision,
) -> Vec<Sample> {
    let board = Board::new(table, view);
    let mut out = Vec::new();
    let mut push = |kind: QuestionKind, options: Vec<Vec<f32>>, chosen: Option<usize>| {
        if let Some(chosen) = chosen.filter(|_| options.len() > 1) {
            out.push(Sample { kind, state: board.state_for(kind), options, chosen });
        }
    };
    match (request, answer) {
        (DecisionRequest::Priority(PriorityRequest { options, .. }), Decision::Priority(it)) => {
            let chosen = options.iter().position(|option| option.id == it.option);
            push(QuestionKind::Priority, priority_rows(&board, options), chosen);
        }
        (DecisionRequest::Mulligan(MulliganRequest { options, .. }), Decision::Mulligan(it)) => {
            let chosen = options.iter().position(|option| option.id == it.option);
            push(QuestionKind::Mulligan, mulligan_rows(options), chosen);
        }
        (DecisionRequest::DeclareAttackers(request), Decision::DeclareAttackers(it)) => {
            for candidate in request.candidates.iter().filter(|it| !it.must_attack) {
                let attacks = it.attackers.iter().any(|it| it.attacker == candidate.attacker.id);
                push(
                    QuestionKind::Attack,
                    attack_rows(&board, &candidate.attacker.id),
                    Some(usize::from(attacks)),
                );
            }
        }
        (DecisionRequest::DeclareBlockers(request), Decision::DeclareBlockers(it)) => {
            let attackers: Vec<&str> =
                request.attackers.iter().map(|it| it.attacker.id.as_str()).collect();
            let lethal = facing_lethal(&board, &attackers);
            let mut taken: Vec<&str> = Vec::new();
            for option in &request.attackers {
                let free: Vec<&str> = option
                    .blockers
                    .iter()
                    .map(|it| it.id.as_str())
                    .filter(|it| !taken.contains(it))
                    .collect();
                let ours: Vec<&str> = it
                    .blocks
                    .iter()
                    .filter(|block| block.attacker == option.attacker.id)
                    .map(|block| block.blocker.as_str())
                    .collect();
                // No block is row 0; the teacher's first blocker is the row it
                // took, and the rest of a menace group follow from the scores.
                let chosen = match ours.first() {
                    None => Some(0),
                    Some(first) => free.iter().position(|it| it == first).map(|it| it + 1),
                };
                if !free.is_empty() {
                    push(
                        QuestionKind::Block,
                        block_rows(&board, &option.attacker.id, &free, lethal),
                        chosen,
                    );
                }
                taken.extend(ours);
            }
        }
        (DecisionRequest::ChooseTargets(request), Decision::ChooseTargets(it)) => {
            let chosen = it
                .ids
                .first()
                .and_then(|first| request.legal.iter().position(|option| &option.id == first));
            push(QuestionKind::Target, target_rows(&board, request), chosen);
        }
        _ => {}
    }
    out
}

/// A pilot that answers through another and writes the answers down.
struct Recorder {
    teacher: Box<dyn Pilot>,
    table: Arc<CardTable>,
    seat: PlayerId,
    samples: Rc<RefCell<Vec<(PlayerId, Sample)>>>,
}

impl Pilot for Recorder {
    fn decide(
        &mut self,
        request: &DecisionRequest,
        view: &PlayerView,
        rng: &mut RngState,
    ) -> Decision {
        let answer = self.teacher.decide(request, view, rng);
        let new = samples(&self.table, request, view, &answer);
        self.samples.borrow_mut().extend(new.into_iter().map(|it| (self.seat, it)));
        answer
    }

    fn name(&self) -> &'static str {
        self.teacher.name()
    }
}

/// How a recording run is set up.
#[derive(Debug, Clone, Copy)]
pub struct RecordOptions<'a> {
    /// The decks; every ordered pair of them is played in turn.
    pub decks: &'a [DeckConfig],
    /// The pilot whose answers are recorded.
    pub teacher: &'a PilotKind,
    /// The pilot across the table. When it is the teacher's kind, both seats
    /// are recorded; otherwise only the teacher's.
    pub opponent: &'a PilotKind,
    /// How many games to play.
    pub games: usize,
    /// The run seed; game `i` is played on [`crate::game_seed`] of it.
    pub seed: &'a str,
    /// How many games to play at once.
    pub threads: usize,
    /// The turn a game is a draw after.
    pub turn_limit: u32,
    /// Where `dataset.json` and `records.bin` go.
    pub out_dir: &'a Path,
}

/// What a recording run wrote: `dataset.json`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSummary {
    /// The layout the vectors are in.
    pub feature_version: u32,
    /// Numbers per state vector.
    pub state_dim: usize,
    /// Numbers per option row.
    pub option_dim: usize,
    /// The fingerprint of the cards the games were played with, as a game
    /// file's `cardsHash`: the same seed over other cards is another dataset.
    pub cards_hash: String,
    /// Who was taught from.
    pub teacher: String,
    /// Who sat across.
    pub opponent: String,
    /// The run seed.
    pub seed: String,
    /// The decks, by name.
    pub decks: Vec<String>,
    /// Games played to the end.
    pub games: usize,
    /// Games the engine refused; their records are not written.
    pub failed: usize,
    /// How many records, in total.
    pub records: usize,
    /// How many records of each question kind.
    pub by_kind: BTreeMap<String, usize>,
    /// The teacher seat's wins, over the finished games it played.
    pub teacher_wins: usize,
    /// Wall-clock seconds, and games per second over them.
    pub seconds: f64,
    /// Games per second.
    pub games_per_second: f64,
}

/// What one game left behind: its records, already encoded, and its outcome.
struct Played {
    bytes: Vec<u8>,
    counts: BTreeMap<String, usize>,
    teacher_won: bool,
    failed: bool,
}

/// How many games are played before their records are written out.
///
/// The records of a chunk are held in memory until it is written, in game
/// order, so the file does not depend on the thread count; 512 games of
/// records is a few hundred megabytes at most.
const CHUNK: usize = 512;

/// Play the games and write the dataset.
///
/// # Errors
///
/// [`MatchError`] when there are no games or fewer than two decks, the thread
/// pool cannot be built, or the files cannot be written.
pub fn record(
    cards: &CardIndex,
    options: &RecordOptions<'_>,
) -> Result<DatasetSummary, MatchError> {
    if options.games == 0 {
        return Err(MatchError::NoGames(0));
    }
    let pairs = deck_pairs(options.decks);
    let write_error = |path: &Path, error: &dyn std::fmt::Display| MatchError::Write {
        path: path.display().to_string(),
        reason: error.to_string(),
    };
    if pairs.is_empty() {
        return Err(write_error(options.out_dir, &"recording needs at least two decks"));
    }
    fs::create_dir_all(options.out_dir).map_err(|error| write_error(options.out_dir, &error))?;
    let records_path = options.out_dir.join("records.bin");
    let file =
        fs::File::create(&records_path).map_err(|error| write_error(&records_path, &error))?;
    let mut out = BufWriter::new(file);

    let table = Arc::new(CardTable::new(cards));
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(options.threads.max(1))
        .build()
        .map_err(|error| MatchError::Threads(error.to_string()))?;
    let started = Instant::now();
    let (mut games, mut failed, mut wins) = (0, 0, 0);
    let mut by_kind: BTreeMap<String, usize> = BTreeMap::new();
    for start in (0..options.games).step_by(CHUNK) {
        let end = (start + CHUNK).min(options.games);
        let played: Vec<Played> = pool.install(|| {
            (start..end)
                .into_par_iter()
                .map(|index| play(cards, &table, &pairs, options, index))
                .collect()
        });
        for game in played {
            out.write_all(&game.bytes).map_err(|error| write_error(&records_path, &error))?;
            if game.failed {
                failed += 1;
                continue;
            }
            games += 1;
            wins += usize::from(game.teacher_won);
            for (kind, count) in game.counts {
                *by_kind.entry(kind).or_default() += count;
            }
        }
    }
    out.flush().map_err(|error| write_error(&records_path, &error))?;

    let seconds = started.elapsed().as_secs_f64();
    let summary = DatasetSummary {
        feature_version: FEATURE_VERSION,
        state_dim: STATE_DIM,
        option_dim: OPTION_DIM,
        cards_hash: crate::cards::cards_hash(cards),
        teacher: options.teacher.name().to_owned(),
        opponent: options.opponent.name().to_owned(),
        seed: options.seed.to_owned(),
        decks: options.decks.iter().map(|it| it.name.clone()).collect(),
        games,
        failed,
        records: by_kind.values().sum(),
        by_kind,
        teacher_wins: wins,
        seconds,
        games_per_second: per_second(games + failed, seconds),
    };
    let path = options.out_dir.join("dataset.json");
    let json =
        serde_json::to_string_pretty(&summary).map_err(|error| write_error(&path, &error))?;
    fs::write(&path, json + "\n").map_err(|error| write_error(&path, &error))?;
    Ok(summary)
}

/// Play game `index` with the teacher recorded, and encode what it left.
fn play(
    cards: &CardIndex,
    table: &Arc<CardTable>,
    pairs: &[(DeckConfig, DeckConfig)],
    options: &RecordOptions<'_>,
    index: usize,
) -> Played {
    let (left, right) = &pairs[index % pairs.len()];
    let seed =
        format!("{:016x}", crate::game_seed(engine::rng::hash_seed(options.seed), index as u64));
    let both = options.teacher.name() == options.opponent.name();
    let teacher_seat = seat_of(index);
    let samples = Rc::new(RefCell::new(Vec::new()));
    let mut pilots: Vec<Box<dyn Pilot>> = [PlayerId(0), PlayerId(1)]
        .into_iter()
        .map(|seat| {
            if both || seat == teacher_seat {
                Box::new(Recorder {
                    teacher: options.teacher.build(),
                    table: Arc::clone(table),
                    seat,
                    samples: Rc::clone(&samples),
                }) as Box<dyn Pilot>
            } else {
                options.opponent.build()
            }
        })
        .collect();
    let decks = vec![left.clone(), right.clone()];
    let Ok(record) = run_game(cards, decks, &seed, &mut pilots, arena_rules(options.turn_limit))
    else {
        return Played {
            bytes: Vec::new(),
            counts: BTreeMap::new(),
            teacher_won: false,
            failed: true,
        };
    };

    let winner = record.result.winner;
    let mut bytes = Vec::new();
    let mut counts = BTreeMap::new();
    let game = u32::try_from(index).unwrap_or(u32::MAX);
    for (seat, sample) in samples.take() {
        let outcome: i8 = match winner {
            Some(it) if it == seat => 1,
            Some(_) => -1,
            None => 0,
        };
        encode(&mut bytes, game, seat, outcome, &sample);
        *counts.entry(format!("{:?}", sample.kind).to_lowercase()).or_default() += 1;
    }
    Played { bytes, counts, teacher_won: winner == Some(teacher_seat), failed: false }
}

/// Append one record in the layout of the module table.
fn encode(out: &mut Vec<u8>, game: u32, seat: PlayerId, outcome: i8, sample: &Sample) {
    let options = u16::try_from(sample.options.len()).unwrap_or(u16::MAX);
    let chosen = u16::try_from(sample.chosen).unwrap_or(u16::MAX);
    out.extend(game.to_le_bytes());
    out.push(sample.kind.index());
    out.push(seat.0);
    out.extend(outcome.to_le_bytes());
    out.push(0);
    out.extend(options.to_le_bytes());
    out.extend(chosen.to_le_bytes());
    for value in sample.state.iter().chain(sample.options.iter().flatten()) {
        out.extend(value.to_le_bytes());
    }
}

/// `count / seconds`, or zero for no time at all.
#[expect(clippy::cast_precision_loss, reason = "a run is thousands of games, not 2^53")]
fn per_second(count: usize, seconds: f64) -> f64 {
    if seconds > 0.0 { count as f64 / seconds } else { 0.0 }
}
