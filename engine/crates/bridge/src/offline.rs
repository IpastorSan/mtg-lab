//! The subcommands that play games instead of answering JSON-RPC.
//!
//! `mtg-engine fuzz` and `mtg-engine replay` are the shell's way into
//! [`arena`]: one hunts for bugs, the other proves a recorded game still comes
//! out the same. Both are thin — they read a flag, call one function in `arena`
//! and print what it gave back — because the rules and the invariants belong in
//! a library the bridge's `replay` method can call too, not in a `main`.
//!
//! # Rust idiom this module leans on: printing is the only side effect
//!
//! Every function here ends with a `Report` value and one `println!`. The
//! decision of *what happened* is made in `arena`, is a value, and is testable
//! without a process; the decision of *how to say it* is made here and is one
//! line. That split is why the bridge's `replay` method and `mtg-engine replay`
//! cannot drift: they are the same call with a different printer.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use arena::cards::{self, PathError};
use arena::deck::{self, LoadedDeck};
use arena::fuzz::{self, FuzzReport};
use arena::replay::{ReplayRequest, replay};
use carddsl::Scenario;
use engine::advance::DeckConfig;
use engine::state::CardIndex;
use engine::testing::run_scenario;

use crate::fail;

/// Which decks a fuzz run plays with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum DeckSource {
    /// Three sixty-card decks built from the engine's fixture cards.
    ///
    /// The default, and the only source with creatures in it until the compiler
    /// fills `data/cards/compiled/`.
    Fixtures,
    /// The Arena starter decks, restricted to the cards that are loaded.
    Starters,
}

/// Play `seeds` random-pilot games, checking every invariant, and report.
pub fn fuzz(
    seeds: usize,
    source: DeckSource,
    cards_dir: Option<&Path>,
    decks_dir: &Path,
    threads: Option<usize>,
) -> ExitCode {
    let cards = match load_cards(cards_dir) {
        Ok(cards) => cards,
        Err(error) => return fail(&error.to_string()),
    };
    let decks = match decks_for(source, &cards, decks_dir) {
        Ok(decks) => decks,
        Err(message) => return fail(&message),
    };
    let threads = threads.unwrap_or_else(default_threads);
    println!(
        "fuzzing {seeds} seed(s) over {} deck(s) and {} card(s) on {threads} thread(s)",
        decks.len(),
        cards.len()
    );
    for deck in &decks {
        println!("  {} ({} cards)", deck.name, deck.cards.len());
    }

    let started = Instant::now();
    let report = fuzz::fuzz_on(&cards, &decks, "fuzz", seeds, threads);
    print_report(&report, started.elapsed().as_secs_f64());

    if report.failures.is_empty() { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

/// Re-run a recorded decision list and print the hash it came to.
pub fn replay_file(path: &Path, cards_dir: Option<&Path>) -> ExitCode {
    let cards = match load_cards(cards_dir) {
        Ok(cards) => cards,
        Err(error) => return fail(&error.to_string()),
    };
    let source = match fs::read_to_string(path) {
        Ok(source) => source,
        Err(error) => return fail(&format!("{}: {error}", path.display())),
    };
    let request: ReplayRequest = match serde_json::from_str(&source) {
        Ok(request) => request,
        Err(error) => return fail(&format!("{}: {error}", path.display())),
    };
    match replay(&cards, &request) {
        Ok(result) => match serde_json::to_string_pretty(&result) {
            Ok(json) => {
                println!("{json}");
                ExitCode::SUCCESS
            }
            Err(error) => fail(&format!("the result could not be printed: {error}")),
        },
        Err(error) => fail(&error.to_string()),
    }
}

/// The card index a subcommand plays with: the token catalogue, plus whatever
/// `--cards` points at (the engine's fixtures when it points nowhere).
///
/// The tokens come along every time, for every subcommand, because a card that
/// says `create a Food token` looks `token:food` up like any other definition.
/// Loading them only for `test-cards` was how `fuzz --cards data/cards/compiled`
/// came to abort one game in nine with "no card definition for `token:food`"
/// the first time a compiled card made one — a report that read as a rules bug
/// and was a missing flag.
fn load_cards(dir: Option<&Path>) -> Result<CardIndex, PathError> {
    cards::playable(dir)
}

/// Run every scenario file under a directory, and say how each one went.
///
/// The cards a scenario needs are whatever `--cards` points at, plus the token
/// catalogue [`load_cards`] adds every time: a scenario for a card that makes a
/// Food has to be able to look `token:food` up, and forgetting the flag would
/// report that as the card being broken.
pub fn test_cards(dir: &Path, card_dirs: &[PathBuf]) -> ExitCode {
    let mut index = CardIndex::default();
    // `None` is the engine's fixtures, exactly as `fuzz` and `replay` read the
    // same flag; the only difference here is that the flag may be repeated.
    let sources: Vec<Option<&Path>> = if card_dirs.is_empty() {
        vec![None]
    } else {
        card_dirs.iter().map(|it| Some(it.as_path())).collect()
    };
    for source in sources {
        match load_cards(source) {
            Ok(loaded) => index.extend(loaded),
            Err(error) => return fail(&error.to_string()),
        }
    }

    let paths = match scenario_files_in(dir) {
        Ok(paths) => paths,
        Err(error) => return fail(&error.to_string()),
    };
    if paths.is_empty() {
        return fail(&format!("no `*{SCENARIO_SUFFIX}` files in {}", dir.display()));
    }

    println!("{} scenario(s) over {} card(s)", paths.len(), index.len());
    let mut failed = 0_usize;
    for path in &paths {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let scenario = match read_scenario(path) {
            Ok(scenario) => scenario,
            Err(reason) => {
                failed += 1;
                println!("FAIL {name}");
                println!("       {reason}");
                continue;
            }
        };
        let result = run_scenario(&index, &scenario);
        if result.passed {
            println!("ok   {name}  {}", result.name);
            continue;
        }
        failed += 1;
        println!("FAIL {name}  {}", result.name);
        for failure in &result.failures {
            println!("       {failure}");
        }
    }

    if failed == 0 {
        println!("{} scenario(s) passed", paths.len());
        return ExitCode::SUCCESS;
    }
    eprintln!("{failed} of {} scenario(s) failed", paths.len());
    ExitCode::FAILURE
}

/// What a scenario file is called.
const SCENARIO_SUFFIX: &str = ".test.json";

/// Every scenario file in a directory, in a stable order.
fn scenario_files_in(dir: &Path) -> Result<Vec<PathBuf>, PathError> {
    let mut paths = cards::json_files_in(dir)?;
    paths.retain(|path| {
        path.file_name().is_some_and(|it| it.to_string_lossy().ends_with(SCENARIO_SUFFIX))
    });
    Ok(paths)
}

/// Read one scenario file, or say what is wrong with it.
///
/// The engine has no I/O by design, so reading the file is the bridge's job and
/// `run_scenario` only ever sees a value — which is also what lets the same
/// function serve the JSON-RPC method, where the scenario arrives over a pipe
/// and there is no file at all.
pub fn read_scenario(path: &Path) -> Result<Scenario, String> {
    let source = fs::read_to_string(path).map_err(|error| error.to_string())?;
    serde_json::from_str(&source).map_err(|error| error.to_string())
}

/// The decks a fuzz run plays with, as the flag asked for them.
fn decks_for(
    source: DeckSource,
    cards: &CardIndex,
    decks_dir: &Path,
) -> Result<Vec<DeckConfig>, String> {
    match source {
        DeckSource::Fixtures => {
            let decks = deck::fixture_decks(cards);
            if decks.len() < 2 {
                return Err(format!(
                    "the loaded cards build only {} fixture deck(s); \
                     fuzzing needs two to play each other",
                    decks.len()
                ));
            }
            Ok(decks)
        }
        DeckSource::Starters => {
            let loaded = deck::starters(decks_dir, cards).map_err(|error| error.to_string())?;
            report_stripping(&loaded);
            Ok(loaded.into_iter().map(|it| it.deck).collect())
        }
    }
}

/// Say out loud what the card index took out of each starter.
///
/// Loudly on purpose: a benchmark number from a deck that quietly lost half its
/// cards is worse than no number, and this is the one place anybody sees it.
fn report_stripping(decks: &[LoadedDeck]) {
    for loaded in decks {
        let stripped = loaded.stripped_count();
        if stripped == 0 {
            continue;
        }
        println!(
            "  {}: {stripped} card(s) stripped, {} left — e.g. {}",
            loaded.deck.name,
            loaded.deck.cards.len(),
            loaded
                .stripped
                .iter()
                .take(3)
                .map(|it| it.name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        );
    }
}

/// Print what a fuzz run found, failures last so they are what is left on screen.
fn print_report(report: &FuzzReport, seconds: f64) {
    // Tenths of a turn, worked out in integers: a fuzz report is a count of
    // games, and turning two counts into floats to divide them is how a clippy
    // lint and a rounding argument both get started.
    let tenths =
        if report.games == 0 { 0 } else { u64::from(report.turns) * 10 / report.games as u64 };
    println!(
        "{} game(s), {} decision(s), {}.{} turns each, in {seconds:.1}s",
        report.games,
        report.decisions,
        tenths / 10,
        tenths % 10
    );
    for (ending, count) in &report.endings {
        println!("  {count} × {ending}");
    }
    if report.failures.is_empty() {
        println!("no failures");
        return;
    }
    eprintln!("{} failure(s):", report.failures.len());
    for failure in &report.failures {
        eprintln!("  {failure}");
    }
}

/// How many threads a fuzz run uses when nobody says.
///
/// Every core, because seeds are independent and the invariants are what make a
/// run slow — the same work divided is the same result. `--threads 1` is what a
/// failing seed is reproduced with, and it produces exactly the same report.
fn default_threads() -> usize {
    std::thread::available_parallelism().map_or(1, std::num::NonZero::get)
}

/// Where the starter decks live, relative to the repository root.
#[must_use]
pub fn default_decks_dir() -> PathBuf {
    PathBuf::from("data/decks/starters")
}
