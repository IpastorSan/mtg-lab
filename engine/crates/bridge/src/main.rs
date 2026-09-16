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
//! # Rust idiom this crate leans on: parse, don't validate
//!
//! `clap`'s derive turns the command line into a `Cli` value whose variants are
//! the only shapes the program can be in; there is no `if args.len() > 2` and no
//! stringly-typed dispatch. The same move happens one layer in, where a request
//! is deserialised straight into the enum of methods the engine implements.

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
            Self::RunMatch => "run-match",
            Self::Fuzz => "fuzz",
            Self::Replay => "replay",
            Self::TestCards => "test-cards",
        }
    }
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    eprintln!("mtg-engine {}: not implemented", cli.command.name());
    ExitCode::from(EXIT_NOT_IMPLEMENTED)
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
}
