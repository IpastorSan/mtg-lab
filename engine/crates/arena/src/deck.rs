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
//! [`load`] is the single-deck form, for `run-match --deck-a`, and what it hands
//! back is what `support-report.json` is written from: [`support_report`] and
//! [`not_whole`] live here too, beside [`LoadedDeck::is_whole`], for the same
//! reason `packages/arena/src/deck.ts` keeps them in one file — "which cards
//! did this deck lose, and may a run still call itself a benchmark?" is one
//! question.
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

use crate::cards::{self, PathError};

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

    /// Whether this deck is the deck on its decklist.
    ///
    /// Nothing stripped, and enough cards left to play at all. The gate a
    /// benchmark result has to pass — the same one `isRunnable` is in
    /// `packages/arena/src/deck.ts` — because a win rate over a deck that
    /// quietly lost twenty cards describes a deck nobody built.
    #[must_use]
    pub fn is_whole(&self) -> bool {
        self.stripped.is_empty() && self.deck.cards.len() >= MIN_DECK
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

/// Read every starter deck in a directory, restricted to what the index holds.
///
/// Decks that end up under [`MIN_DECK`] cards are dropped rather than returned:
/// a deck of two Islands is not a deck, and a fuzz run should play only what it
/// says it is playing. Dropping every deck is an error, and that error names
/// them, because "no decks" without a list is a dead end for whoever reads it.
///
/// # Errors
///
/// [`PathError`] if the directory cannot be read, if a file in it is not a
/// decklist, or if no deck at all survived the stripping.
pub fn starters(dir: &Path, cards: &CardIndex) -> Result<Vec<LoadedDeck>, PathError> {
    let by_name = names_in(cards);
    let mut decks = Vec::new();
    let mut too_thin = Vec::new();
    for path in cards::json_files_in(dir)? {
        let loaded = restrict(&read_list(&path)?, &by_name);
        if loaded.deck.cards.len() < MIN_DECK {
            too_thin.push(loaded.deck.name);
        } else {
            decks.push(loaded);
        }
    }
    if decks.is_empty() {
        return Err(cards::problem(
            dir,
            &format!(
                "every starter stripped down to fewer than {MIN_DECK} cards ({}); \
                 `data/cards/compiled/` is empty until the compiler lands, so use the \
                 fixture decks instead",
                too_thin.join(", ")
            ),
        ));
    }
    Ok(decks)
}

/// What a run had to drop to play, written as `support-report.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportReport {
    /// How many games were played.
    pub games: usize,
    /// Whether the run was allowed to play with incomplete decks.
    pub allow_partial: bool,
    /// Whether *both* decks are whole.
    pub runnable: bool,
    /// One entry per deck, in seat order.
    pub decks: Vec<DeckSupport>,
}

/// What one deck had to lose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckSupport {
    /// The deck's name.
    pub deck: String,
    /// The file it was read from.
    pub path: String,
    /// How many cards the engine was actually handed.
    pub cards: usize,
    /// Whether this deck is whole.
    pub runnable: bool,
    /// Every entry that did not make it, and why.
    pub stripped: Vec<Stripped>,
}

/// One side of a match: a deck, and the file it was read from.
///
/// The path is here because `support-report.json` names it — a report that says
/// a deck lost twenty cards is only actionable if it says *which file* to
/// compile the cards for. `packages/arena`'s `LoadedDeck` carries the same three
/// facts in one type; here the path stays out of [`LoadedDeck`] so that the
/// decks a fuzz run builds, which come from no file, need not invent one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MatchDeck {
    /// The file the decklist was read from, as the caller spelled it.
    pub path: String,
    /// The deck, and what the card index took out of it.
    pub loaded: LoadedDeck,
}

impl MatchDeck {
    /// Read one decklist as a side of a match.
    ///
    /// # Errors
    ///
    /// As [`load`].
    pub fn read(path: &Path, cards: &CardIndex) -> Result<Self, PathError> {
        Ok(Self { path: path.display().to_string(), loaded: load(path, cards)? })
    }
}

/// What the decks had to lose, for the file written beside the games.
///
/// `supportReport` in `packages/arena/src/deck.ts`, field for field.
#[must_use]
pub fn support_report(decks: &[&MatchDeck], games: usize, allow_partial: bool) -> SupportReport {
    SupportReport {
        games,
        allow_partial,
        runnable: decks.iter().all(|it| it.loaded.is_whole()),
        decks: decks
            .iter()
            .map(|it| DeckSupport {
                deck: it.loaded.deck.name.clone(),
                path: it.path.clone(),
                cards: it.loaded.deck.cards.len(),
                runnable: it.loaded.is_whole(),
                stripped: it.loaded.stripped.clone(),
            })
            .collect(),
    }
}

/// The decks that are not whole, listed, or `None` when both are.
#[must_use]
pub fn not_whole(decks: &[&MatchDeck]) -> Option<String> {
    let lines: Vec<String> = decks
        .iter()
        .filter(|it| !it.loaded.is_whole())
        .map(|it| {
            let dropped: Vec<String> = it
                .loaded
                .stripped
                .iter()
                .map(|entry| format!("{} ×{} ({:?})", entry.name, entry.count, entry.reason))
                .collect();
            format!(
                "  {}: {} cards, lost {}",
                it.loaded.deck.name,
                it.loaded.deck.cards.len(),
                dropped.join(", ")
            )
        })
        .collect();
    if lines.is_empty() { None } else { Some(lines.join("\n")) }
}

/// Read one decklist, restricted to what the index holds.
///
/// The single-deck form of [`starters`], for `mtg-engine run-match --deck-a`: a
/// match is about *one* deck, and which one is a path the caller typed rather
/// than whatever a directory happened to contain. A deck that strips down to
/// nothing comes back as a [`LoadedDeck`] with everything in `stripped` rather
/// than as an error — whether that is fatal is [`LoadedDeck::is_whole`]'s
/// question, and `--allow-partial` is how a caller answers it.
///
/// # Errors
///
/// [`PathError`] if the file cannot be read or is not a decklist.
pub fn load(path: &Path, cards: &CardIndex) -> Result<LoadedDeck, PathError> {
    Ok(restrict(&read_list(path)?, &names_in(cards)))
}

/// Read one decklist file, or say what is wrong with it.
///
/// The one place a `*.json` decklist becomes a value, so [`load`] and
/// [`starters`] cannot come to different conclusions about a file — or report
/// the same bad one two ways.
///
/// # Errors
///
/// [`PathError`] if the file cannot be read or is not a decklist.
fn read_list(path: &Path) -> Result<StarterDeck, PathError> {
    let source =
        fs::read_to_string(path).map_err(|error| cards::problem(path, &error.to_string()))?;
    serde_json::from_str(&source).map_err(|error| cards::problem(path, &error.to_string()))
}

/// The starter decks the benchmark calls Standard-legal, as files.
///
/// Read out of `data/decks/starters/README.md` rather than listed here, exactly
/// as `packages/cards/src/cli/starters.ts` reads it: the table is written by
/// `scripts/scrape-starters.ts` and says which decks are all-Standard and free
/// of Universes Beyond, and a second copy of the list in Rust would be right
/// once and then quietly wrong. A row is
/// `| Deck | Colors | Resolved | Standard-legal | Universes Beyond | tier |`,
/// the tier is the last cell, and the name slugs to the file it came from.
///
/// # Errors
///
/// [`PathError`] if the README cannot be read or names no Standard deck.
pub fn standard_starters(dir: &Path) -> Result<Vec<PathBuf>, PathError> {
    let readme = dir.join("README.md");
    let source =
        fs::read_to_string(&readme).map_err(|error| cards::problem(&readme, &error.to_string()))?;
    let mut files = Vec::new();
    for line in source.lines() {
        let cells: Vec<&str> = line.split('|').map(str::trim).collect();
        // Split on `|` gives an empty cell at each end, so a six-column row is
        // eight cells and the tier is the second from the back.
        if cells.len() < 8 || cells[cells.len() - 2] != "standard" {
            continue;
        }
        let name = cells[1];
        if name.is_empty() || name == "Deck" || name.starts_with("---") {
            continue;
        }
        files.push(dir.join(format!("{}.json", slug(name))));
    }
    if files.is_empty() {
        return Err(cards::problem(&readme, "no deck in the table is on the Standard tier"));
    }
    Ok(files)
}

/// A name as a path segment: `"Cat Attack"` is `cat-attack`.
///
/// The same rule as `slugify` in `packages/cards`, so a Rust run and a
/// TypeScript run put the same match in the same directory name.
#[must_use]
pub fn slug(name: &str) -> String {
    let mut slugged = String::with_capacity(name.len());
    for character in name.chars() {
        if character.is_ascii_alphanumeric() {
            slugged.push(character.to_ascii_lowercase());
        } else if !slugged.ends_with('-') {
            slugged.push('-');
        }
    }
    slugged.trim_matches('-').to_owned()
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
///
/// Since MTG-21 they also carry the things the interpreter grew: a dies-trigger,
/// an attack trigger that makes a token, a prowess-shaped spell trigger, an
/// end-step trigger, an Equipment, a ward creature, a kicker spell, and two ways
/// of putting counters on a creature. That is what makes the fuzzer worth
/// running against them — an invariant only catches a bug in code the random
/// pilots actually reach.
///
/// Since MTG-50 they also carry three triggers about the creature they are
/// printed on: `curious-scholar` entering, `eager-charger` attacking and
/// `doomed-footsoldier` dying.
const FIXTURE_DECKS: &[(&str, &[(usize, &str)])] = &[
    (
        "Selesnya Beasts",
        &[
            (11, "fixture:forest"),
            (11, "fixture:plains"),
            (4, "fixture:canopy-spider"),
            (3, "fixture:grizzly-bears"),
            (3, "fixture:hexproof-sentinel"),
            (2, "fixture:rampaging-brute"),
            (3, "fixture:blessed-cleric"),
            (3, "fixture:sword-sergeant"),
            (3, "fixture:watchful-knight"),
            (2, "fixture:stone-guardian"),
            (2, "fixture:anthem-of-champions"),
            (3, "fixture:giant-growth"),
            (2, "fixture:pacifism"),
            (4, "fixture:nurturing-druid"),
            (2, "fixture:muster-sergeant"),
            (2, "fixture:bronze-blade"),
        ],
    ),
    (
        "Rakdos Aggro",
        &[
            (12, "fixture:mountain"),
            (12, "fixture:swamp"),
            (3, "fixture:reckless-raider"),
            (2, "fixture:eager-charger"),
            (4, "fixture:snarling-pack"),
            (3, "fixture:twinblade-duelist"),
            (2, "fixture:doomed-footsoldier"),
            (3, "fixture:hill-giant"),
            (3, "fixture:venom-adder"),
            (4, "fixture:lightning-strike"),
            (2, "fixture:disfigure"),
            (4, "fixture:bloodthorn-vampire"),
            (2, "fixture:kindled-adept"),
            (2, "fixture:searing-blast"),
            (2, "fixture:withering-touch"),
        ],
    ),
    (
        "Azorius Skies",
        &[
            (12, "fixture:island"),
            (12, "fixture:plains"),
            (4, "fixture:storm-crow"),
            (2, "fixture:curious-scholar"),
            (4, "fixture:blessed-cleric"),
            (3, "fixture:sword-sergeant"),
            (3, "fixture:watchful-knight"),
            (3, "fixture:stone-guardian"),
            (4, "fixture:barricade-wall"),
            (4, "fixture:veteran-captain"),
            (2, "fixture:lone-champion"),
            (2, "fixture:pacifism"),
            (3, "fixture:warded-oracle"),
            (2, "fixture:tithe-collector"),
        ],
    ),
];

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
    fn a_deck_name_slugs_to_the_file_the_scraper_wrote() {
        assert_eq!(super::slug("Cat Attack"), "cat-attack");
        assert_eq!(super::slug("Goblins Everywhere!"), "goblins-everywhere");
        assert_eq!(super::slug("Learn from the Land"), "learn-from-the-land");
    }

    #[test]
    fn the_standard_tier_is_read_off_the_starters_readme() {
        let dir = std::path::PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../data/decks/starters"
        ));
        let files = super::standard_starters(&dir).expect("the README lists the tiers");
        assert_eq!(files.len(), 10, "the table says ten decks are Standard: {files:?}");
        assert!(files.iter().all(|it| it.exists()), "a listed deck has no file: {files:?}");
        assert!(files.iter().any(|it| it.ends_with("cat-attack.json")));
        assert!(
            !files.iter().any(|it| it.ends_with("keep-the-peace.json")),
            "an all-starters deck is on the Standard list"
        );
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
