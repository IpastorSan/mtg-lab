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
//! Three subcommands work today. `serve` is the bridge itself ([`server`]).
//! `schema` prints the JSON Schema bundle ([`schema`]) that generates the
//! TypeScript types and steers the compiler's structured output — the same
//! bundle the bridge's `schema` method returns, so an offline pipeline and a
//! running pilot cannot be looking at two different contracts. `validate-card`
//! says whether one file would load, exiting 0 or 1 so a pipeline can branch on
//! it; it is the offline form of the bridge's `validate_card` method, because
//! the compile loop will call that one over a running `serve`, thousands of
//! times, rather than paying for a process per card. Both go through
//! `carddsl::validate`, so they cannot drift.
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
    Fuzz,
    /// Re-run a recorded decision list and compare the final state hash.
    Replay,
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
            Self::Fuzz => "fuzz",
            Self::Replay => "replay",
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
        Command::RunMatch | Command::Fuzz | Command::Replay | Command::TestCards => {
            eprintln!("mtg-engine {}: not implemented", command.name());
            ExitCode::from(EXIT_NOT_IMPLEMENTED)
        }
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
fn fail(message: &str) -> ExitCode {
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
