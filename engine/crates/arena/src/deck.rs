//! Turning a decklist into sixty cards the engine can actually play.
//!
//! Two sources, and they exist for different reasons.
//!
//! [`starters`] reads `data/decks/starters/*.json` — the fifteen Arena starter
//! decks, in mage-bench's list form, `"4 [SET:num] Card Name"` — and **strips
//! every card the loaded [`CardIndex`] has never heard of**, reporting what it
//! took out. That is the benchmark's deck source, and stripping rather than
//! refusing is what lets the engine be exercised against real deck shapes while
//! the compiler is still filling `data/cards/compiled/`. What a stripped deck is
//! *not* is a benchmark result: [`crate::match_is_runnable`] is the gate for
//! that, and it wants whole decks.
//!
//! [`fixture_decks`] builds three sixty-card decks out of the engine's own
//! fixture cards. Until M2 compiles a real card, a stripped starter is basic
//! lands and nothing else — a game with no creature in it, which is the one
//! shape a combat fuzzer must not be limited to. These three have lands, a curve
//! and every combat keyword the fixtures carry.
//!
//! # Rust idiom this module leans on: parse, don't validate
//!
//! A line becomes a [`DeckLine`] or it becomes `None`; after
//! [`parse_line`] no code downstream has to wonder whether `"4 [M21:85] Wall of
//! Runes"` had a count on the front. The same move happens again at the index:
//! a name that is not in the [`CardIndex`] never becomes a [`CardKey`], so a
//! deck value cannot name a card that does not exist.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use engine::advance::DeckConfig;
use engine::state::{CardIndex, CardKey};
use serde::{Deserialize, Serialize};

/// How many cards a stripped deck needs before it is worth playing.
///
/// An opening hand is seven. Below that the game is over before anybody has a
/// decision to make, and a fuzz run over such a deck measures the mulligan.
pub const MIN_DECK: usize = 7;

/// A decklist as `data/decks/starters/*.json` holds it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarterDeck {
    /// The deck's name, as Arena shows it.
    pub name: String,
    /// One line per entry, `"4 [SET:num] Card Name"`.
    pub cards: Vec<String>,
}

/// One line of a decklist, taken apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeckLine {
    /// How many copies.
    pub count: u32,
    /// The set code, e.g. `M21`.
    pub set: String,
    /// The collector number within that set.
    pub number: String,
    /// The card's name, which is what the index is searched by.
    pub name: String,
}

/// A deck the engine can be handed, and what had to come out of it first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedDeck {
    /// The deck, ready for [`engine::new_game`].
    pub deck: DeckConfig,
    /// What was taken out, so a report can say so out loud.
    pub stripped: Vec<Stripped>,
}

impl LoadedDeck {
    /// How many cards were removed altogether.
    #[must_use]
    pub fn stripped_count(&self) -> u32 {
        self.stripped.iter().map(|it| it.count).sum()
    }
}

/// One entry a deck lost, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stripped {
    /// How many copies were dropped.
    pub count: u32,
    /// The card's name, as the decklist spelled it.
    pub name: String,
    /// Why it went: not compiled yet, or compiled but unplayable.
    pub reason: StripReason,
}

/// Why a card did not make it into the deck.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StripReason {
    /// No definition with that name is in the index.
    NotCompiled,
    /// There is a definition, but `support.status` says the engine cannot play it.
    NotPlayable,
    /// The line was not in the `"4 [SET:num] Name"` form.
    Unreadable,
}

/// A decklist that could not be turned into a deck.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeckError {
    /// The file it came from.
    pub path: PathBuf,
    /// What is wrong with it.
    pub reason: String,
}

impl std::fmt::Display for DeckError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.path.display(), self.reason)
    }
}

impl std::error::Error for DeckError {}

/// Read every starter deck in a directory, restricted to what the index holds.
///
/// Decks that end up under [`MIN_DECK`] cards are dropped rather than returned:
/// a deck of two Islands is not a deck, and a fuzz run should say which decks it
/// is actually playing. The caller is told how many went that way.
///
/// # Errors
///
/// [`DeckError`] if the directory cannot be read, if a file in it is not a
/// decklist, or if no deck at all survived the stripping.
pub fn starters(dir: &Path, cards: &CardIndex) -> Result<Vec<LoadedDeck>, DeckError> {
    let entries = fs::read_dir(dir)
        .map_err(|error| DeckError { path: dir.to_path_buf(), reason: error.to_string() })?;
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|it| it == "json"))
        .collect();
    paths.sort();

    let by_name = names_in(cards);
    let mut decks = Vec::new();
    let mut too_thin = Vec::new();
    for path in paths {
        let loaded = starter(&path, &by_name)?;
        if loaded.deck.cards.len() < MIN_DECK {
            too_thin.push(loaded.deck.name);
        } else {
            decks.push(loaded);
        }
    }
    if decks.is_empty() {
        return Err(DeckError {
            path: dir.to_path_buf(),
            reason: format!(
                "every starter stripped down to fewer than {MIN_DECK} cards ({}); \
                 `data/cards/compiled/` is empty until the compiler lands, so use the \
                 fixture decks instead",
                too_thin.join(", ")
            ),
        });
    }
    Ok(decks)
}

/// Read one starter deck, restricted to the cards the index holds.
///
/// # Errors
///
/// [`DeckError`] if the file cannot be read or is not a decklist.
pub fn starter_at(path: &Path, cards: &CardIndex) -> Result<LoadedDeck, DeckError> {
    starter(path, &names_in(cards))
}

/// Take a decklist line apart: `"4 [M21:85] Wall of Runes"`.
///
/// `None` for anything that is not in that form, which the caller reports as a
/// stripped line rather than guessing what it meant.
#[must_use]
pub fn parse_line(line: &str) -> Option<DeckLine> {
    let (count, rest) = line.trim().split_once(' ')?;
    let count: u32 = count.parse().ok()?;
    let rest = rest.trim_start();
    let (code, name) = rest.strip_prefix('[')?.split_once(']')?;
    let (set, number) = code.split_once(':')?;
    let name = name.trim();
    if set.is_empty() || number.is_empty() || name.is_empty() {
        return None;
    }
    Some(DeckLine { count, set: set.to_owned(), number: number.to_owned(), name: name.to_owned() })
}

/// Three sixty-card decks built out of whatever fixture cards the index holds.
///
/// Every entry is dropped if its card is missing, so this returns only decks
/// that are complete — an incomplete fixture deck means somebody deleted a
/// fixture, and a fuzz run over a deck that is quietly nineteen cards long is
/// worse than one that refuses to start.
#[must_use]
pub fn fixture_decks(cards: &CardIndex) -> Vec<DeckConfig> {
    FIXTURE_DECKS
        .iter()
        .filter(|(_, entries)| entries.iter().all(|(_, key)| cards.contains_key(*key)))
        .map(|(name, entries)| DeckConfig {
            name: (*name).to_owned(),
            cards: entries
                .iter()
                .flat_map(|(count, key)| std::iter::repeat_n((*key).to_owned(), *count))
                .collect(),
        })
        .collect()
}

/// Sixty cards each: lands, a curve, and between them every combat keyword the
/// fixtures carry — flying, reach, first strike, double strike, deathtouch,
/// trample, menace, vigilance, defender, lifelink, indestructible, hexproof and
/// haste — plus an anthem, an aura and two burn spells to make the board move.
const FIXTURE_DECKS: &[(&str, &[(usize, &str)])] = &[
    (
        "Selesnya Beasts",
        &[
            (11, "fixture:forest"),
            (11, "fixture:plains"),
            (4, "fixture:canopy-spider"),
            (4, "fixture:grizzly-bears"),
            (4, "fixture:hexproof-sentinel"),
            (3, "fixture:rampaging-brute"),
            (4, "fixture:blessed-cleric"),
            (4, "fixture:sword-sergeant"),
            (4, "fixture:watchful-knight"),
            (3, "fixture:stone-guardian"),
            (2, "fixture:anthem-of-champions"),
            (4, "fixture:giant-growth"),
            (2, "fixture:pacifism"),
        ],
    ),
    (
        "Rakdos Aggro",
        &[
            (12, "fixture:mountain"),
            (12, "fixture:swamp"),
            (6, "fixture:reckless-raider"),
            (6, "fixture:snarling-pack"),
            (6, "fixture:twinblade-duelist"),
            (4, "fixture:hill-giant"),
            (6, "fixture:venom-adder"),
            (4, "fixture:lightning-strike"),
            (4, "fixture:disfigure"),
        ],
    ),
    (
        "Azorius Skies",
        &[
            (12, "fixture:island"),
            (12, "fixture:plains"),
            (8, "fixture:storm-crow"),
            (4, "fixture:blessed-cleric"),
            (4, "fixture:sword-sergeant"),
            (4, "fixture:watchful-knight"),
            (4, "fixture:stone-guardian"),
            (4, "fixture:barricade-wall"),
            (4, "fixture:veteran-captain"),
            (2, "fixture:lone-champion"),
            (2, "fixture:pacifism"),
        ],
    ),
];

/// Read one decklist and strip it down to the index.
fn starter(path: &Path, by_name: &NameIndex<'_>) -> Result<LoadedDeck, DeckError> {
    let source = fs::read_to_string(path)
        .map_err(|error| DeckError { path: path.to_path_buf(), reason: error.to_string() })?;
    let list: StarterDeck = serde_json::from_str(&source)
        .map_err(|error| DeckError { path: path.to_path_buf(), reason: error.to_string() })?;
    Ok(restrict(&list, by_name))
}

/// Keep the lines the index can play, and say what the rest were.
fn restrict(list: &StarterDeck, by_name: &NameIndex<'_>) -> LoadedDeck {
    let mut cards = Vec::new();
    let mut stripped = Vec::new();
    for line in &list.cards {
        let Some(entry) = parse_line(line) else {
            stripped.push(Stripped {
                count: 1,
                name: line.clone(),
                reason: StripReason::Unreadable,
            });
            continue;
        };
        match by_name.get(&fold(&entry.name)) {
            Some((key, true)) => {
                cards.extend(std::iter::repeat_n((*key).clone(), entry.count as usize));
            }
            Some((_, false)) => stripped.push(Stripped {
                count: entry.count,
                name: entry.name,
                reason: StripReason::NotPlayable,
            }),
            None => stripped.push(Stripped {
                count: entry.count,
                name: entry.name,
                reason: StripReason::NotCompiled,
            }),
        }
    }
    LoadedDeck { deck: DeckConfig { name: list.name.clone(), cards }, stripped }
}

/// Every card in the index by folded name, and whether the engine can play it.
///
/// Unplayable cards stay in the map so a report can tell "we have never compiled
/// this" ([`StripReason::NotCompiled`]) from "we compiled it and it does not
/// work" ([`StripReason::NotPlayable`]) — the first is the compiler's backlog,
/// the second is the engine's.
fn names_in(cards: &CardIndex) -> NameIndex<'_> {
    let mut by_name = BTreeMap::new();
    // Keys in sorted order so that two cards with one name resolve the same way
    // on every run; a decklist naming such a card is a data problem either way.
    let mut keys: Vec<&CardKey> = cards.keys().collect();
    keys.sort();
    for key in keys {
        let card = &cards[key];
        by_name.entry(fold(&card.name)).or_insert((key, card.support.status.is_playable()));
    }
    by_name
}

/// Card keys by folded name, with "can the engine play it?" alongside.
type NameIndex<'a> = BTreeMap<String, (&'a CardKey, bool)>;

/// Names are compared folded: Arena and Scryfall disagree about case and about
/// the apostrophe in `Healer's Hawk` often enough to be worth one line here.
fn fold(name: &str) -> String {
    name.to_lowercase().replace('\u{2019}', "'")
}

#[cfg(test)]
mod tests {
    use super::{DeckLine, StarterDeck, StripReason, fixture_decks, parse_line, restrict};
    use crate::cards::fixtures;
    use std::collections::BTreeMap;

    #[test]
    fn a_decklist_line_comes_apart_into_its_four_parts() {
        assert_eq!(
            parse_line("2 [M21:85] Wall of Runes"),
            Some(DeckLine {
                count: 2,
                set: "M21".to_owned(),
                number: "85".to_owned(),
                name: "Wall of Runes".to_owned(),
            })
        );
        assert_eq!(parse_line("25 [TRK:319] Island").map(|it| it.count), Some(25));
    }

    #[test]
    fn a_line_that_is_not_in_the_form_is_not_guessed_at() {
        assert_eq!(parse_line("Wall of Runes"), None);
        assert_eq!(parse_line("4 Wall of Runes"), None);
        assert_eq!(parse_line("four [M21:85] Wall of Runes"), None);
        assert_eq!(parse_line("4 [M21] Wall of Runes"), None);
        assert_eq!(parse_line("4 [M21:85] "), None);
    }

    #[test]
    fn a_starter_keeps_what_the_index_knows_and_reports_the_rest() {
        let cards = fixtures().expect("the fixtures load");
        let by_name = super::names_in(&cards);
        let list = StarterDeck {
            name: "Aerial Domination".to_owned(),
            cards: vec![
                "25 [TRK:319] Island".to_owned(),
                "2 [M21:85] Wall of Runes".to_owned(),
                "not a line".to_owned(),
            ],
        };

        let loaded = restrict(&list, &by_name);
        assert_eq!(loaded.deck.cards.len(), 25, "the basics survive: the fixtures have an Island");
        assert!(loaded.deck.cards.iter().all(|it| it == "fixture:island"));
        assert_eq!(loaded.stripped_count(), 3);
        assert_eq!(loaded.stripped[0].reason, StripReason::NotCompiled);
        assert_eq!(loaded.stripped[1].reason, StripReason::Unreadable);
    }

    #[test]
    fn an_empty_index_strips_everything() {
        let list = StarterDeck {
            name: "Aerial Domination".to_owned(),
            cards: vec!["25 [TRK:319] Island".to_owned()],
        };
        let loaded = restrict(&list, &BTreeMap::new());
        assert!(loaded.deck.cards.is_empty());
        assert_eq!(loaded.stripped_count(), 25);
    }

    #[test]
    fn every_fixture_deck_is_sixty_cards_the_index_holds() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        assert_eq!(decks.len(), 3, "a fixture deck names a card that is not there");
        for deck in decks {
            assert_eq!(deck.cards.len(), 60, "{} is not sixty cards", deck.name);
            assert!(deck.cards.iter().all(|key| cards.contains_key(key)));
        }
    }
}
