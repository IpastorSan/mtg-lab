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
use thiserror::Error;

/// A file on disk the arena could not use, and why.
///
/// One type for card files and for decklists: both failures are "this path, this
/// sentence", and whoever reads the message does not care which module built it.
/// `thiserror` writes the `Display` and `Error` impls, the way
/// [`engine::EngineError`] already does.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("{}: {reason}", path.display())]
pub struct PathError {
    /// The file, or the directory, that could not be read.
    pub path: PathBuf,
    /// What is wrong with it, in a sentence.
    pub reason: String,
}

/// Read every `*.json` card file in a directory into an index.
///
/// Every file is parsed *and* validated, because a card that parses but refers
/// to an ability it does not have is a card the engine would fail on halfway
/// through a fuzz run, and a fuzz failure should mean the engine is wrong.
///
/// # Errors
///
/// [`PathError`] naming the first file that will not load, a directory that
/// cannot be read, or one with no cards in it — an index that is silently empty
/// is a run where every deck is refused for the wrong reason.
pub fn load_dir(dir: &Path) -> Result<CardIndex, PathError> {
    let paths = json_files_in(dir)?;
    if paths.is_empty() {
        return Err(problem(dir, "no card files in here"));
    }
    let mut index = CardIndex::new();
    for path in paths {
        let card = read_card(&path)?;
        index.insert(card.key.clone(), card);
    }
    Ok(index)
}

/// The engine's own fixture cards: 37 hand-written cards with every combat
/// keyword between them.
///
/// The fuzzer's default card set until `data/cards/compiled/` is filled by the
/// compiler in M2. They are the engine's test fixtures on purpose — they are the
/// only cards in the repository that are known to be playable end to end.
///
/// # Errors
///
/// As [`load_dir`].
pub fn fixtures() -> Result<CardIndex, PathError> {
    load_dir(&fixture_dir())
}

/// Where the engine's fixture cards live in this checkout.
#[must_use]
pub fn fixture_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../engine/tests/fixtures"))
}

/// Every hand-written token definition, ready to be merged into a card index.
///
/// A game needs these loaded for the same reason it needs the cards: `create a
/// Food token` names `token:food`, and the engine looks it up like any other
/// definition. They are a separate directory rather than part of
/// `data/cards/compiled/` because nothing compiles them — see
/// [`carddsl::token`].
///
/// # Errors
///
/// As [`load_dir`], plus [`PathError`] naming the first file in the catalogue
/// that is not a usable token definition.
pub fn tokens() -> Result<CardIndex, PathError> {
    let dir = token_dir();
    let index = load_dir(&dir)?;
    for card in index.values() {
        carddsl::TokenDef::new(card.clone()).map_err(|error| problem(&dir, &error.to_string()))?;
    }
    Ok(index)
}

/// Everything a game can look up: the token catalogue plus the cards in `dir`,
/// or plus the engine's fixtures when there is no directory.
///
/// This is the one definition of "the loaded set" that the offline subcommands,
/// the bridge and the golden replay share, and [`cards_hash`] is taken over all
/// of it — tokens included, because a Food that resolves differently is a
/// different game. Loading tokens on only some doors was how `fuzz --cards`
/// aborted on `token:food` while `test-cards` on the same cards passed.
///
/// # Errors
///
/// As [`tokens`] and [`load_dir`].
pub fn playable(dir: Option<&Path>) -> Result<CardIndex, PathError> {
    let mut index = tokens()?;
    index.extend(match dir {
        Some(dir) => load_dir(dir)?,
        None => fixtures()?,
    });
    Ok(index)
}

/// Where the token catalogue lives in this checkout.
#[must_use]
pub fn token_dir() -> PathBuf {
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../data/tokens"))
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
    fingerprint(&joined)
}

/// Sixteen hex digits of whatever this text is.
///
/// The one place a fingerprint is spelled, so a card set and a game state are
/// hashed the same way and two of them can be compared like with like. FNV-1a
/// from [`engine::rng::hash_seed`], which is stable forever on purpose: changing
/// it would invalidate every stored replay.
#[must_use]
pub fn fingerprint(text: &str) -> String {
    format!("{:016x}", engine::rng::hash_seed(text))
}

/// Read one card file, parsed and validated.
///
/// The one implementation in the repository: the bridge's `load_cards` and its
/// `validate-card` subcommand both come through here, so a file that loads over
/// JSON-RPC and a file that loads in a fuzz run cannot be two different
/// questions.
///
/// # Errors
///
/// [`PathError`] if the file cannot be read, is not a card, or is a card the DSL
/// refuses — carrying every violation rather than only the first.
pub fn read_card(path: &Path) -> Result<CardDef, PathError> {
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
///
/// Sorted, because an index built in `readdir` order is an index that hashes
/// differently on two machines, and that hash is what a replay is checked
/// against. An empty directory is not an error here: whether it is a problem
/// depends on what the caller wanted out of it, and [`load_dir`] is the caller
/// for which it is.
///
/// # Errors
///
/// [`PathError`] if the directory cannot be read.
pub fn json_files_in(dir: &Path) -> Result<Vec<PathBuf>, PathError> {
    let entries = fs::read_dir(dir).map_err(|error| problem(dir, &error.to_string()))?;
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|it| it == "json"))
        .collect();
    paths.sort();
    Ok(paths)
}

/// A failure, ready to be reported against the path it came from.
pub(crate) fn problem(path: &Path, reason: &str) -> PathError {
    PathError { path: path.to_path_buf(), reason: reason.to_owned() }
}

#[cfg(test)]
mod tests {
    use super::{cards_hash, fixtures, tokens};

    #[test]
    fn the_fixture_set_loads_and_is_playable() {
        let cards = fixtures().expect("the engine's fixtures load");
        assert!(cards.len() > 20, "only {} fixture cards", cards.len());
        assert!(cards.contains_key("fixture:grizzly-bears"));
        assert!(cards.values().all(|it| it.support.status.is_playable()));
    }

    #[test]
    fn every_token_in_the_catalogue_is_a_token_the_engine_could_create() {
        let tokens = tokens().expect("the token catalogue loads");
        assert!(tokens.contains_key("token:food"), "the worked example's token");
        assert!(tokens.contains_key("token:treasure"));
        // Every starter deck that makes a creature token names one of these, so
        // a missing entry is a card that compiles and then cannot resolve.
        for key in ["token:soldier", "token:goblin", "token:cat", "token:spirit"] {
            assert!(tokens.contains_key(key), "the catalogue has no {key}");
        }
        assert!(tokens.keys().all(|key| key.starts_with("token:")), "{:?}", tokens.keys());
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
