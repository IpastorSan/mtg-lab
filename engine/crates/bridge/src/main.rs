//! `mtg-engine`: the only way anything outside Rust reaches the engine.
//!
//! This binary will own the JSON-RPC 2.0 server over stdin/stdout (one message
//! per line, LF-only framing) that `packages/engine-client` talks to, plus the
//! offline subcommands below. It is deliberately thin — parsing, dispatch and
//! error mapping only — so that learning Rust happens in `engine`, not in
//! plumbing. Errors are data: every failure comes back as a code a pilot can
//! read (`illegal_decision`, `unknown_game`, `invalid_card`, `unsupported_card`),
//! never as a panic or a dropped connection.
//!
//! Five subcommands work today. `serve` is the bridge itself ([`server`]).
//! `schema` prints the JSON Schema bundle ([`schema`]) that generates the
//! TypeScript types and steers the compiler's structured output — the same
//! bundle the bridge's `schema` method returns, so an offline pipeline and a
//! running pilot cannot be looking at two different contracts. `validate-card`
//! says whether one file would load, exiting 0 or 1 so a pipeline can branch on
//! it; it is the offline form of the bridge's `validate_card` method, because
//! the compile loop will call that one over a running `serve`, thousands of
//! times, rather than paying for a process per card. Both go through
//! `carddsl::validate`, so they cannot drift. `fuzz` and `replay` ([`offline`])
//! play games: the first hunts for panics and broken invariants over thousands
//! of seeded random-pilot games, the second re-runs one recorded game and prints
//! the hash it came to. `run-match` and `test-cards` are still stubs.
//!
//! # Rust idiom this crate leans on: parse, don't validate
//!
//! `clap`'s derive turns the command line into a `Cli` value whose variants are
//! the only shapes the program can be in; there is no `if args.len() > 2` and no
//! stringly-typed dispatch. The same move happens one layer in, where a card
//! file is deserialised straight into `CardDef` — after that line, no code has
//! to wonder whether a field is missing or a `kind` is one the engine knows. The
//! bridge does it once more for every request: `params` becomes a struct with
//! `deny_unknown_fields`, so a misspelled field is a readable refusal rather
//! than a silently ignored argument.

mod offline;
mod rpc;
mod schema;
mod server;

use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};

/// Exit code for a subcommand that is scaffolded but not implemented yet.
const EXIT_NOT_IMPLEMENTED: u8 = 2;

#[derive(Debug, Parser)]
#[command(name = "mtg-engine", version, about, long_about = None)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Debug, Subcommand)]
enum Command {
    /// Serve the JSON-RPC bridge over stdin/stdout.
    Serve,
    /// Print the JSON Schema of the card DSL, views and decision requests.
    Schema,
    /// Check that one compiled card file would load, and say why if it would not.
    ValidateCard {
        /// The card JSON to check.
        path: PathBuf,
    },
    /// Play games between two decks with native pilots.
    RunMatch,
    /// Play seeded random-pilot games, looking for panics and rule violations.
    Fuzz {
        /// How many games to play.
        #[arg(long, default_value_t = 100)]
        seeds: usize,
        /// Which decks to play them with.
        #[arg(long, value_enum, default_value_t = offline::DeckSource::Fixtures)]
        decks: offline::DeckSource,
        /// A directory of compiled card files; the engine's fixtures otherwise.
        #[arg(long)]
        cards: Option<PathBuf>,
        /// Where the starter decklists are, for `--decks starters`.
        #[arg(long, default_value_os_t = offline::default_decks_dir())]
        decks_dir: PathBuf,
        /// How many threads to play on; every core when absent, 1 to reproduce.
        #[arg(long)]
        threads: Option<usize>,
    },
    /// Re-run a recorded decision list and compare the final state hash.
    Replay {
        /// The replay request JSON: `{ cardsHash, seed, decks, decisions }`.
        path: PathBuf,
        /// A directory of compiled card files; the engine's fixtures otherwise.
        #[arg(long)]
        cards: Option<PathBuf>,
    },
    /// Run the per-card scenario tests under a directory.
    TestCards,
}

impl Command {
    /// The name this subcommand is invoked by, for diagnostics.
    const fn name(&self) -> &'static str {
        match self {
            Self::Serve => "serve",
            Self::Schema => "schema",
            Self::ValidateCard { .. } => "validate-card",
            Self::RunMatch => "run-match",
            Self::Fuzz { .. } => "fuzz",
            Self::Replay { .. } => "replay",
            Self::TestCards => "test-cards",
        }
    }
}

fn main() -> ExitCode {
    let command = Cli::parse().command;
    match &command {
        Command::Serve => serve(),
        Command::Schema => print_schema(),
        Command::ValidateCard { path } => validate_card(path),
        Command::Fuzz { seeds, decks, cards, decks_dir, threads } => {
            offline::fuzz(*seeds, *decks, cards.as_deref(), decks_dir, *threads)
        }
        Command::Replay { path, cards } => offline::replay_file(path, cards.as_deref()),
        // The two that are still scaffolding. Each says which issue it waits
        // on, because "not implemented" on its own sends the reader to the
        // source to find out whether anybody ever intends to write it.
        Command::RunMatch => not_yet(
            &command,
            "the native match runner is MTG-35; `mtg-engine fuzz` plays random-pilot games today",
        ),
        Command::TestCards => not_yet(&command, "the scenario runner is MTG-20"),
    }
}

/// Say which issue a scaffolded subcommand is waiting on.
fn not_yet(command: &Command, waiting_on: &str) -> ExitCode {
    eprintln!("mtg-engine {}: {waiting_on}", command.name());
    ExitCode::from(EXIT_NOT_IMPLEMENTED)
}

/// Answer JSON-RPC on stdin until it ends.
///
/// A closed pipe is how a client says it is finished — it drops the process —
/// so it is a clean exit and not a failure worth a message.
fn serve() -> ExitCode {
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = io::stdout().lock();
    match server::serve(&mut input, &mut output) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
        Err(error) => fail(&format!("the bridge stopped: {error}")),
    }
}

/// Print the schema bundle on stdout, ready to be piped into a file.
///
/// Written rather than `println!`ed because this output is *made* to be piped,
/// and a reader that stops early — `| head`, `| jq .cardDef` — closes the pipe
/// under us. That is the reader's business, not a panic and not a failure.
fn print_schema() -> ExitCode {
    let json = match serde_json::to_string_pretty(&schema::bundle()) {
        Ok(json) => json,
        Err(error) => return fail(&format!("the schema could not be printed: {error}")),
    };
    match writeln!(io::stdout().lock(), "{json}") {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) if error.kind() == io::ErrorKind::BrokenPipe => ExitCode::SUCCESS,
        Err(error) => fail(&format!("the schema could not be printed: {error}")),
    }
}

/// Check one card file, reporting every problem rather than just the first.
///
/// The same [`server::read_card`] the bridge's `load_cards` calls, so the CLI
/// and the wire cannot come to different conclusions about the same file.
fn validate_card(path: &Path) -> ExitCode {
    match server::read_card(path) {
        Ok(card) => {
            println!("{}: ok", card.name);
            ExitCode::SUCCESS
        }
        Err(error) => fail(&error.message),
    }
}

/// Report a problem on stderr and ask for a non-zero exit.
///
/// Every subcommand's one way of giving up, so the prefix on a failure is the
/// same wherever it came from and a shell script can grep for it.
pub(crate) fn fail(message: &str) -> ExitCode {
    eprintln!("mtg-engine: {message}");
    ExitCode::FAILURE
}

#[cfg(test)]
mod tests {
    use super::{Cli, Command};
    use clap::{CommandFactory, Parser};

    #[test]
    fn the_cli_definition_is_well_formed() {
        Cli::command().debug_assert();
    }

    #[test]
    fn subcommands_use_kebab_case() {
        let cli = Cli::try_parse_from(["mtg-engine", "run-match"]).expect("run-match parses");
        assert!(matches!(cli.command, Command::RunMatch));
        assert_eq!(cli.command.name(), "run-match");
    }

    #[test]
    fn validate_card_takes_the_file_to_check() {
        let cli = Cli::try_parse_from(["mtg-engine", "validate-card", "pacifism.json"])
            .expect("validate-card parses");
        let Command::ValidateCard { path } = cli.command else { panic!("wrong subcommand") };
        assert_eq!(path.as_os_str(), "pacifism.json");
    }

    #[test]
    fn validate_card_needs_a_file() {
        Cli::try_parse_from(["mtg-engine", "validate-card"]).expect_err("the path is required");
    }
}
