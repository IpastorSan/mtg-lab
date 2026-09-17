//! Where the cards a native run is played with come from, and how they are
//! fingerprinted.
//!
//! The bridge loads its [`CardIndex`] over JSON-RPC (`load_cards`); the offline
//! subcommands have nobody to ask, so they read a directory of compiled card
//! files themselves. Both end up with the same `HashMap<CardKey, CardDef>`,
//! which is all the engine ever wants.
//!
//! # Rust idiom this module leans on: `include`-free compile-time paths
//!
//! [`fixture_dir`] is built from `CARGO_MANIFEST_DIR`, a path `cargo` bakes in
//! at compile time. `mtg-engine fuzz` is a developer tool that runs against the
//! checkout it was built from, so pointing it at the engine's own test fixtures
//! costs nothing and cannot go stale: add a fixture card and the next build
//! sees it, with no list to keep in step. Anything shipped anywhere else passes
//! `--cards <dir>` instead.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use carddsl::CardDef;
use engine::state::CardIndex;

/// A directory of card files that would not load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CardsError {
    /// The file, or the directory, that could not be read.
    pub path: PathBuf,
    /// What is wrong with it, in a sentence.
    pub reason: String,
}

impl std::fmt::Display for CardsError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.path.display(), self.reason)
    }
}

impl std::error::Error for CardsError {}

/// Read every `*.json` card file in a directory into an index.
///
/// Every file is parsed *and* validated, because a card that parses but refers
/// to an ability it does not have is a card the engine would fail on halfway
/// through a fuzz run, and a fuzz failure should mean the engine is wrong.
///
/// # Errors
///
/// [`CardsError`] naming the first file that will not load, or the directory
/// that cannot be read.
pub fn load_dir(dir: &Path) -> Result<CardIndex, CardsError> {
    let mut index = CardIndex::new();
    for path in json_files_in(dir)? {
        let card = read_card(&path)?;
        index.insert(card.key.clone(), card);
    }
    Ok(index)
}

/// The engine's own fixture cards: 28 hand-written cards with every combat
/// keyword between them.
///
/// The fuzzer's default card set until `data/cards/compiled/` is filled by the
/// compiler in M2. They are the engine's test fixtures on purpose — they are the
/// only cards in the repository that are known to be playable end to end.
///
/// # Errors
///
/// As [`load_dir`].
pub fn fixtures() -> Result<CardIndex, CardsError> {
    load_dir(&fixture_dir())
}

/// Where the engine's fixture cards live in this checkout.
#[must_use]
pub fn fixture_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../engine/tests/fixtures"))
}

/// A fingerprint of a whole card set, for a replay to be checked against.
///
/// A replay is a list of decisions, and a decision is an id; the same id means
/// something else against a different set of cards. Hashing the *canonical* form
/// of every definition, in key order, means a reformatted card file does not
/// invalidate a golden replay but a changed card does.
#[must_use]
pub fn cards_hash(cards: &CardIndex) -> String {
    let ordered: BTreeMap<&str, String> =
        cards.iter().map(|(key, card)| (key.as_str(), carddsl::to_canonical_json(card))).collect();
    let mut joined = String::new();
    for (key, card) in ordered {
        joined.push_str(key);
        joined.push('\u{1}');
        joined.push_str(&card);
        joined.push('\u{1}');
    }
    format!("{:016x}", engine::rng::hash_seed(&joined))
}

/// Read one card file, parsed and validated.
fn read_card(path: &Path) -> Result<CardDef, CardsError> {
    let source = fs::read_to_string(path).map_err(|error| problem(path, &error.to_string()))?;
    let card: CardDef =
        serde_json::from_str(&source).map_err(|error| problem(path, &error.to_string()))?;
    let violations = carddsl::validate(&card);
    if violations.is_empty() {
        return Ok(card);
    }
    let reasons: Vec<String> = violations.iter().map(ToString::to_string).collect();
    Err(problem(path, &reasons.join("; ")))
}

/// The `*.json` files in a directory, in a stable order.
fn json_files_in(dir: &Path) -> Result<Vec<PathBuf>, CardsError> {
    let entries = fs::read_dir(dir).map_err(|error| problem(dir, &error.to_string()))?;
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|it| it == "json"))
        .collect();
    paths.sort();
    if paths.is_empty() {
        return Err(problem(dir, "no card files in here"));
    }
    Ok(paths)
}

/// A failure, ready to be reported against the path it came from.
fn problem(path: &Path, reason: &str) -> CardsError {
    CardsError { path: path.to_path_buf(), reason: reason.to_owned() }
}

#[cfg(test)]
mod tests {
    use super::{cards_hash, fixtures};

    #[test]
    fn the_fixture_set_loads_and_is_playable() {
        let cards = fixtures().expect("the engine's fixtures load");
        assert!(cards.len() > 20, "only {} fixture cards", cards.len());
        assert!(cards.contains_key("fixture:grizzly-bears"));
        assert!(cards.values().all(|it| it.support.status.is_playable()));
    }

    #[test]
    fn the_hash_is_the_set_and_not_the_order_it_was_read_in() {
        let cards = fixtures().expect("the engine's fixtures load");
        let hash = cards_hash(&cards);
        assert_eq!(hash, cards_hash(&cards.clone()));

        let mut fewer = cards;
        fewer.remove("fixture:grizzly-bears");
        assert_ne!(hash, cards_hash(&fewer), "a missing card is a different set");
    }
}
