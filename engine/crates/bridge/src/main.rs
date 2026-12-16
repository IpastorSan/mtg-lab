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
//! Eight subcommands work today. `serve` is the bridge itself ([`server`]).
//! `schema` prints the JSON Schema bundle ([`schema`]) that generates the
//! TypeScript types and steers the compiler's structured output — the same
//! bundle the bridge's `schema` method returns, so an offline pipeline and a
//! running pilot cannot be looking at two different contracts — and
//! `schema --vocabulary` prints the same DSL as prose ([`vocabulary`]), which is
//! what the compiler's *prompt* is built from. `validate-card`
//! says whether one file would load, exiting 0 or 1 so a pipeline can branch on
//! it; it is the offline form of the bridge's `validate_card` method, because
//! the compile loop will call that one over a running `serve`, thousands of
//! times, rather than paying for a process per card. Both go through
//! `carddsl::validate`, so they cannot drift. `fuzz`, `replay` and `test-cards`
//! ([`offline`]) play games: the first hunts for panics and broken invariants
//! over thousands of seeded random-pilot games, the second re-runs one recorded
//! game and prints the hash it came to, and the third runs every `*.test.json`
//! scenario under a directory and exits 1 if one of them does not hold — the
//! offline form of the bridge's `run_scenario`, and the same function behind
//! both. `run-match` plays a deck against one opponent or against every Standard
//! starter with the native pilots, writing the benchmark directory `pnpm arena
//! verify` reads, and `record` plays teacher games and writes every question
//! the teacher answered as a training record for the policy pilot; `selfplay`
//! is `record` with a sampling policy as the teacher, for self-play learning.
//! Every game-playing subcommand flies a trained policy from `--policy <weights.json>`.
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
mod vocabulary;

use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};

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
    Schema {
        /// Print `VOCABULARY.md` instead: the same DSL in prose, for a model.
        #[arg(long)]
        vocabulary: bool,
    },
    /// Check that one compiled card file would load, and say why if it would not.
    ValidateCard {
        /// The card JSON to check.
        path: PathBuf,
    },
    /// Play games between two decks with native pilots, and write them down.
    RunMatch(offline::MatchArgs),
    /// Play seeded games, random pilots by default, looking for panics and rule violations.
    Fuzz(offline::FuzzArgs),
    /// Play teacher games and write its answers down as a policy's training set.
    Record(offline::RecordArgs),
    /// Play a sampling policy against itself or a league opponent, recording its returns.
    Selfplay(offline::SelfplayArgs),
    /// Re-run a recorded decision list and compare the final state hash.
    Replay {
        /// The replay request JSON: `{ cardsHash, seed, decks, decisions }`.
        path: PathBuf,
        /// A directory of compiled card files; the engine's fixtures otherwise.
        #[arg(long)]
        cards: Option<PathBuf>,
    },
    /// Run the per-card scenario tests under a directory.
    TestCards {
        /// The directory of `*.test.json` scenarios to run.
        dir: PathBuf,
        /// A directory of card files the scenarios name; may be repeated. The
        /// engine's fixtures when absent, and the token catalogue always.
        #[arg(long)]
        cards: Vec<PathBuf>,
    },
}

fn main() -> ExitCode {
    let command = Cli::parse().command;
    match &command {
        Command::Serve => serve(),
        Command::Schema { vocabulary } => print_schema(*vocabulary),
        Command::ValidateCard { path } => validate_card(path),
        Command::Fuzz(args) => offline::fuzz(args),
        Command::Record(args) => offline::record(args),
        Command::Selfplay(args) => offline::selfplay(args),
        Command::Replay { path, cards } => offline::replay_file(path, cards.as_deref()),
        Command::TestCards { dir, cards } => offline::test_cards(dir, cards),
        Command::RunMatch(args) => offline::run_match(args),
    }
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
/// `--vocabulary` prints the same DSL as Markdown instead. It is one document
/// read two ways: `ajv` and a model's structured-output mode want the schema,
/// and the model's *prompt* wants the prose, so both come out of the `///`
/// comments in `carddsl` and neither can go stale against the other.
fn print_schema(vocabulary: bool) -> ExitCode {
    let printed = if vocabulary {
        Ok(vocabulary::markdown(&carddsl::schema()))
    } else {
        serde_json::to_string_pretty(&schema::bundle()).map(|json| json + "\n")
    };
    let text = match printed {
        Ok(text) => text,
        Err(error) => return fail(&format!("the schema could not be printed: {error}")),
    };
    match write!(io::stdout().lock(), "{text}") {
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
    use super::{Cli, Command, offline};
    use clap::{CommandFactory, Parser};

    #[test]
    fn the_cli_definition_is_well_formed() {
        Cli::command().debug_assert();
    }

    #[test]
    fn subcommands_use_kebab_case() {
        let cli = Cli::try_parse_from([
            "mtg-engine",
            "run-match",
            "--deck-a",
            "deck.json",
            "--deck-b",
            "starters",
            "--out",
            "/tmp/run",
        ])
        .expect("run-match parses");
        let Command::RunMatch(args) = cli.command else { panic!("wrong subcommand") };
        assert_eq!(args.deck_b, "starters");
        assert_eq!(args.pilot, offline::PilotName::Greedy, "the default pilot is the greedy one");
        assert_eq!(args.opponent.opponent_pilot, None, "an absent opponent pilot mirrors --pilot");
    }

    #[test]
    fn a_match_needs_a_deck_an_opponent_and_somewhere_to_write() {
        Cli::try_parse_from(["mtg-engine", "run-match"]).expect_err("the three are required");
    }

    #[test]
    fn record_teaches_with_greedy_over_the_starters_by_default() {
        let cli = Cli::try_parse_from(["mtg-engine", "record", "--out", "/tmp/dataset"])
            .expect("record parses");
        let Command::Record(args) = cli.command else { panic!("wrong subcommand") };
        assert_eq!(args.pilot, offline::PilotName::Greedy);
        assert_eq!(args.run.decks, offline::DeckSource::Starters);
        assert_eq!(args.policy.policy, None);
    }

    #[test]
    fn fuzz_takes_a_policy_pilot_and_its_weights() {
        let cli = Cli::try_parse_from([
            "mtg-engine",
            "fuzz",
            "--pilot",
            "policy",
            "--policy",
            "data/policies/greedy-v1.json",
        ])
        .expect("fuzz parses");
        let Command::Fuzz(args) = cli.command else { panic!("wrong subcommand") };
        assert_eq!(args.pilot, offline::PilotName::Policy);
        assert!(args.policy.policy.is_some());
    }

    #[test]
    fn selfplay_samples_the_policy_and_takes_a_league_opponent() {
        let cli = Cli::try_parse_from([
            "mtg-engine",
            "selfplay",
            "--policy",
            "data/policies/greedy-v1.json",
            "--opponent-policy",
            "data/policies/selfplay/gen-3.json",
            "--out",
            "/tmp/selfplay",
        ])
        .expect("selfplay parses");
        let Command::Selfplay(args) = cli.command else { panic!("wrong subcommand") };
        assert!((args.temperature - 1.0).abs() < f32::EPSILON, "it samples by default");
        assert_eq!(
            args.run.opponent.opponent_pilot, None,
            "the opponent's weights imply its pilot"
        );
        assert!(args.run.opponent.opponent_policy.is_some());
        assert_eq!(args.run.decks, offline::DeckSource::Starters);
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
