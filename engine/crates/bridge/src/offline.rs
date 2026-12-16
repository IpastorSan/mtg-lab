//! The subcommands that play games instead of answering JSON-RPC.
//!
//! `mtg-engine fuzz`, `mtg-engine run-match`, `mtg-engine record` and
//! `mtg-engine replay` are the shell's way into [`arena`]: the first hunts for
//! bugs, the second plays a deck against its opponents and writes the benchmark
//! directory down, the third writes a teacher's answers down as a policy's
//! training set, the fourth proves a recorded game still comes out the same.
//! All four are thin — they
//! read a flag, call one function in `arena` and print what it gave back —
//! because the rules and the invariants belong in a library the bridge's
//! `replay` method can call too, not in a `main`.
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
use std::sync::Arc;
use std::time::Instant;

use arena::cards::{self, PathError};
use arena::deck::{self, LoadedDeck, MatchDeck};
use arena::fuzz::{self, FuzzReport};
use arena::policy::Policy;
use arena::policy::record::{DatasetSummary, RecordOptions};
use arena::replay::{ReplayRequest, replay};
use arena::run::{MatchOptions, MatchSummary, PilotKind};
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

/// Every dial `mtg-engine fuzz` takes.
#[derive(Debug, clap::Args)]
pub struct FuzzArgs {
    /// How many games to play.
    #[arg(long, default_value_t = 100)]
    pub seeds: usize,
    /// Which decks to play them with.
    #[arg(long, value_enum, default_value_t = DeckSource::Fixtures)]
    pub decks: DeckSource,
    /// A directory of compiled card files; the engine's fixtures otherwise.
    #[arg(long)]
    pub cards: Option<PathBuf>,
    /// Where the starter decklists are, for `--decks starters`.
    #[arg(long, default_value_os_t = default_decks_dir())]
    pub decks_dir: PathBuf,
    /// How many threads to play on; every core when absent, 1 to reproduce.
    #[arg(long)]
    pub threads: Option<usize>,
    /// Who flies both seats: the random pilot unless another is to be checked.
    #[arg(long, value_enum, default_value_t = PilotName::Random)]
    pub pilot: PilotName,
    /// The policy's weights, for `--pilot policy`.
    #[command(flatten)]
    pub policy: PolicyArgs,
}

/// Play `seeds` seeded games, checking every invariant, and report.
pub fn fuzz(args: &FuzzArgs) -> ExitCode {
    let cards = match load_cards(args.cards.as_deref()) {
        Ok(cards) => cards,
        Err(error) => return fail(&error.to_string()),
    };
    let decks = match decks_for(args.decks, &cards, &args.decks_dir) {
        Ok(decks) => decks,
        Err(message) => return fail(&message),
    };
    let [pilot] = match pilot_kinds([args.pilot], &args.policy, &cards) {
        Ok(kinds) => kinds,
        Err(message) => return fail(&message),
    };
    let (seeds, threads) = (args.seeds, args.threads.unwrap_or_else(default_threads));
    println!(
        "fuzzing {seeds} seed(s) over {} deck(s) and {} card(s) on {threads} thread(s), {} pilots",
        decks.len(),
        cards.len(),
        pilot.name()
    );
    for deck in &decks {
        println!("  {} ({} cards)", deck.name, deck.cards.len());
    }

    let started = Instant::now();
    let report = fuzz::fuzz_on(&cards, &decks, "fuzz", seeds, threads, &pilot);
    print_report(&report, started.elapsed().as_secs_f64());

    if report.failures.is_empty() { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

/// Which native pilot flies a seat, as `--pilot` spells it.
///
/// A `ValueEnum` of its own rather than `arena::PilotKind` with a derive on it:
/// `clap` is the bridge's dependency and the arena is a library that must not
/// grow one. The mapping is one `match`, and it is here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
pub enum PilotName {
    /// Picks uniformly out of what it was offered. The fuzzer's pilot.
    Random,
    /// Curves out, attacks when it is safe, blocks to kill.
    Greedy,
    /// A trained network, from `--policy <weights.json>`.
    Policy,
}

/// Where a policy pilot's weights come from, and how it picks.
///
/// Flattened into every subcommand that takes `--pilot`, so the three spell the
/// two flags the same way.
#[derive(Debug, Clone, clap::Args)]
pub struct PolicyArgs {
    /// The weights file `--pilot policy` flies with (`data/policies/*.json`).
    #[arg(long)]
    pub policy: Option<PathBuf>,
    /// Zero picks the best-scoring answer; above zero, a softmax draw.
    #[arg(long, default_value_t = 0.0)]
    pub temperature: f32,
}

/// The arena's pilots for these names, loading the weights at most once.
///
/// One load shared by both seats and every game: the `Arc` inside
/// [`PilotKind::Policy`] is what each game's pilot clones.
fn pilot_kinds<const N: usize>(
    names: [PilotName; N],
    args: &PolicyArgs,
    cards: &CardIndex,
) -> Result<[PilotKind; N], String> {
    let mut policy = None;
    if names.contains(&PilotName::Policy) {
        let Some(path) = args.policy.as_deref() else {
            return Err("--pilot policy needs --policy <weights.json>".to_owned());
        };
        let source =
            fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?;
        let loaded = Policy::from_json(&source, cards)
            .map_err(|error| format!("{}: {error}", path.display()))?;
        policy = Some(Arc::new(loaded));
    }
    Ok(names.map(|name| match (name, &policy) {
        (PilotName::Random, _) => PilotKind::Random,
        (PilotName::Greedy, _) | (PilotName::Policy, None) => PilotKind::Greedy,
        (PilotName::Policy, Some(policy)) => {
            PilotKind::Policy { policy: Arc::clone(policy), temperature: args.temperature }
        }
    }))
}

/// Every dial `mtg-engine run-match` takes.
///
/// A `clap::Args` struct rather than a dozen parameters: the subcommand's shape
/// is the flags, and putting them in one value means `main.rs` stays a
/// dispatcher and this module owns what a match run *is*.
#[derive(Debug, clap::Args)]
pub struct MatchArgs {
    /// The decklist the match is about.
    #[arg(long)]
    pub deck_a: PathBuf,
    /// The opponent: a decklist, or `starters` for the Standard starter decks.
    #[arg(long)]
    pub deck_b: String,
    /// Who flies `--deck-a`.
    #[arg(long, value_enum, default_value_t = PilotName::Greedy)]
    pub pilot: PilotName,
    /// Who flies the opponent; the same as `--pilot` when absent.
    #[arg(long, value_enum)]
    pub opponent_pilot: Option<PilotName>,
    /// The policy's weights, for either pilot flag naming `policy`.
    #[command(flatten)]
    pub policy: PolicyArgs,
    /// How many games to play against each opponent.
    #[arg(long, default_value_t = 20)]
    pub games: usize,
    /// The match seed; every game seed follows from it.
    #[arg(long, default_value = "benchmark")]
    pub seed: String,
    /// How many games to play at once; every core when absent.
    #[arg(long)]
    pub threads: Option<usize>,
    /// A directory of compiled card files; the engine's fixtures otherwise.
    #[arg(long)]
    pub cards: Option<PathBuf>,
    /// Where the game files and the summaries go.
    #[arg(long)]
    pub out: PathBuf,
    /// The turn a game is called a draw on.
    #[arg(long, default_value_t = arena::run::MATCH_TURN_LIMIT)]
    pub turn_limit: u32,
    /// Where the starter decklists are, for `--deck-b starters`.
    #[arg(long, default_value_os_t = default_decks_dir())]
    pub decks_dir: PathBuf,
    /// Play even with decks the engine cannot play whole, and say so.
    #[arg(long)]
    pub allow_partial: bool,
    /// Write only the summaries, not a `game-<i>.json` per game: for win
    /// rates over thousands of games, where the event logs are gigabytes.
    #[arg(long)]
    pub summary_only: bool,
}

/// Play a deck against one opponent or against the Standard starters.
///
/// One match per opponent, each in its own directory under `--out` named after
/// the opponent — the layout `packages/arena` writes, so `pnpm arena verify`
/// can be pointed at the top of it either way.
pub fn run_match(args: &MatchArgs) -> ExitCode {
    let cards = match load_cards(args.cards.as_deref()) {
        Ok(cards) => cards,
        Err(error) => return fail(&error.to_string()),
    };
    let subject = match MatchDeck::read(&args.deck_a, &cards) {
        Ok(deck) => deck,
        Err(error) => return fail(&error.to_string()),
    };
    let opponents = match opponents_of(args) {
        Ok(paths) => paths,
        Err(error) => return fail(&error.to_string()),
    };
    let threads = args.threads.unwrap_or_else(default_threads);

    let names = [args.pilot, args.opponent_pilot.unwrap_or(args.pilot)];
    let [pilot, opponent_pilot] = match pilot_kinds(names, &args.policy, &cards) {
        Ok(kinds) => kinds,
        Err(message) => return fail(&message),
    };
    println!(
        "{} ({}) as {} vs {} opponent(s) as {}",
        subject.loaded.deck.name,
        describe(&subject.loaded),
        pilot.name(),
        opponents.len(),
        opponent_pilot.name()
    );
    println!(
        "{} game(s) each, seed {}, turn limit {}, on {threads} thread(s)",
        args.games, args.seed, args.turn_limit
    );
    report_stripping(&subject.loaded);

    let started = Instant::now();
    let mut summaries = Vec::new();
    for path in &opponents {
        let opponent = match MatchDeck::read(path, &cards) {
            Ok(deck) => deck,
            Err(error) => return fail(&error.to_string()),
        };
        report_stripping(&opponent.loaded);
        let slug = deck::slug(&opponent.loaded.deck.name);
        let options = MatchOptions {
            deck_a: &subject,
            deck_b: &opponent,
            pilot_a: &pilot,
            pilot_b: &opponent_pilot,
            games: args.games,
            seed: &format!("{}-{slug}", args.seed),
            threads,
            turn_limit: args.turn_limit,
            allow_partial: args.allow_partial,
            out_dir: &args.out.join(&slug),
            game_files: !args.summary_only,
        };
        match arena::run::run_match(&cards, &options) {
            Ok(summary) => summaries.push(summary),
            Err(error) => return fail(&error.to_string()),
        }
    }

    print_match_table(&summaries, args, started.elapsed().as_secs_f64());
    println!("written to {}", args.out.display());
    if summaries.iter().all(|it| it.failures.is_empty()) {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// The decklists the opponent flag names.
fn opponents_of(args: &MatchArgs) -> Result<Vec<PathBuf>, PathError> {
    if args.deck_b == STARTERS {
        return deck::standard_starters(&args.decks_dir);
    }
    Ok(vec![PathBuf::from(&args.deck_b)])
}

/// What `--deck-b` is spelled to mean "every Standard starter deck".
const STARTERS: &str = "starters";

/// How much of one deck the engine can play, for the line above its games.
fn describe(loaded: &LoadedDeck) -> String {
    let kept = loaded.deck.cards.len();
    if loaded.stripped.is_empty() {
        return format!("{kept} cards");
    }
    format!("{kept} cards, {} dropped as unplayable", loaded.stripped_count())
}

/// One line per opponent and a total, the way `arena run` prints a run.
fn print_match_table(summaries: &[MatchSummary], args: &MatchArgs, seconds: f64) {
    let total = format!("all ({} opponents)", summaries.len());
    let width = summaries
        .iter()
        .map(|it| it.opponent.len())
        .chain([total.len(), "Opponent".len()])
        .max()
        .unwrap_or_default();
    println!("\n{:width$}  W-L-D       Win rate  Turns", "Opponent");
    for summary in summaries {
        println!(
            "{:width$}  {:<10}  {:>7.1}%  {:>5.1}",
            summary.opponent,
            format!("{}-{}-{}", summary.wins, summary.losses, summary.draws),
            summary.win_rate * 100.0,
            summary.turns.mean
        );
    }
    let total_of = |pick: fn(&MatchSummary) -> usize| summaries.iter().map(pick).sum::<usize>();
    let games = total_of(|it| it.games);
    let wins = total_of(|it| it.wins);
    let losses = total_of(|it| it.losses);
    let draws = total_of(|it| it.draws);
    let overall = if games == 0 {
        0.0
    } else {
        #[expect(clippy::cast_precision_loss, reason = "a run is thousands of games, not 2^53")]
        {
            wins as f64 / games as f64 * 100.0
        }
    };
    println!("{total:width$}  {:<10}  {overall:>7.1}%", format!("{wins}-{losses}-{draws}"));
    println!("\n{games} game(s) in {seconds:.1}s");
    if args.allow_partial {
        println!(
            "PARTIAL DECKS: cards the engine cannot play were dropped, \
             so these are not benchmark results"
        );
    }
    let failed = total_of(|it| it.failed);
    if failed > 0 {
        eprintln!("{failed} game(s) did not finish — see summary.json");
    }
}

/// Every dial `mtg-engine record` takes.
#[derive(Debug, clap::Args)]
pub struct RecordArgs {
    /// Which decks to play; every ordered pair of them in turn.
    #[arg(long, value_enum, default_value_t = DeckSource::Starters)]
    pub decks: DeckSource,
    /// A directory of compiled card files; the engine's fixtures otherwise.
    #[arg(long)]
    pub cards: Option<PathBuf>,
    /// Where the starter decklists are, for `--decks starters`.
    #[arg(long, default_value_os_t = default_decks_dir())]
    pub decks_dir: PathBuf,
    /// The teacher: whose answers are written down.
    #[arg(long, value_enum, default_value_t = PilotName::Greedy)]
    pub pilot: PilotName,
    /// Who sits across; the teacher again (both seats recorded) when absent.
    #[arg(long, value_enum)]
    pub opponent_pilot: Option<PilotName>,
    /// The policy's weights, for either pilot flag naming `policy`.
    #[command(flatten)]
    pub policy: PolicyArgs,
    /// How many games to play.
    #[arg(long, default_value_t = 1000)]
    pub games: usize,
    /// The run seed; every game seed follows from it.
    #[arg(long, default_value = "record")]
    pub seed: String,
    /// How many games to play at once; every core when absent.
    #[arg(long)]
    pub threads: Option<usize>,
    /// The turn a game is called a draw on.
    #[arg(long, default_value_t = arena::run::MATCH_TURN_LIMIT)]
    pub turn_limit: u32,
    /// Where `dataset.json` and `records.bin` go.
    #[arg(long)]
    pub out: PathBuf,
}

/// Play teacher games and write every question it answered as a record.
///
/// Partial decks are played as they are: a dataset is not a benchmark, and the
/// stripped cards are named above the run like everywhere else.
pub fn record(args: &RecordArgs) -> ExitCode {
    let cards = match load_cards(args.cards.as_deref()) {
        Ok(cards) => cards,
        Err(error) => return fail(&error.to_string()),
    };
    let decks = match decks_for(args.decks, &cards, &args.decks_dir) {
        Ok(decks) => decks,
        Err(message) => return fail(&message),
    };
    let names = [args.pilot, args.opponent_pilot.unwrap_or(args.pilot)];
    let [teacher, opponent] = match pilot_kinds(names, &args.policy, &cards) {
        Ok(kinds) => kinds,
        Err(message) => return fail(&message),
    };
    let threads = args.threads.unwrap_or_else(default_threads);
    println!(
        "recording {} game(s) of {} against {} over {} deck(s) on {threads} thread(s)",
        args.games,
        teacher.name(),
        opponent.name(),
        decks.len()
    );
    let options = RecordOptions {
        decks: &decks,
        teacher: &teacher,
        opponent: &opponent,
        games: args.games,
        seed: &args.seed,
        threads,
        turn_limit: args.turn_limit,
        out_dir: &args.out,
    };
    match arena::policy::record::record(&cards, &options) {
        Ok(summary) => {
            print_dataset(&summary);
            println!("written to {}", args.out.display());
            ExitCode::SUCCESS
        }
        Err(error) => fail(&error.to_string()),
    }
}

/// What a recording came to, in a few lines.
fn print_dataset(summary: &DatasetSummary) {
    println!(
        "{} game(s) ({} failed), {} record(s), {:.0} games/s",
        summary.games, summary.failed, summary.records, summary.games_per_second
    );
    for (kind, count) in &summary.by_kind {
        println!("  {count} × {kind}");
    }
    println!("{} won {} of its {} game(s)", summary.teacher, summary.teacher_wins, summary.games);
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
            for deck in &loaded {
                report_stripping(deck);
            }
            Ok(loaded.into_iter().map(|it| it.deck).collect())
        }
    }
}

/// Say out loud what the card index took out of one deck.
///
/// Loudly on purpose, and with the names: a benchmark number from a deck that
/// quietly lost half its cards is worse than no number, and the names are the
/// list somebody has to compile to make the run mean something. The one such
/// sentence in the binary, so `fuzz --decks starters` and `run-match` cannot
/// report the same condition two ways.
fn report_stripping(loaded: &LoadedDeck) {
    let stripped = loaded.stripped_count();
    if stripped == 0 {
        return;
    }
    let names: Vec<String> =
        loaded.stripped.iter().map(|it| format!("{} ×{}", it.name, it.count)).collect();
    println!(
        "  {}: {stripped} card(s) stripped, {} left — {}",
        loaded.deck.name,
        loaded.deck.cards.len(),
        names.join(", ")
    );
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
