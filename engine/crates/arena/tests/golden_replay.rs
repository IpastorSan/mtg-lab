//! One whole game, committed, and the hash it must keep producing.
//!
//! `tests/golden/replay.json` is a real random-pilot game between two fixture
//! decks: the seed, the decks and every decision, in the shape `docs/plan.md`
//! gives a replay. This file checks three things about it, and each one catches
//! a different kind of drift:
//!
//! 1. **The recording still replays**, and to the snapshotted hash. A change
//!    that makes any card behave differently moves `finalStateHash` and fails
//!    here rather than in a benchmark number three weeks later.
//! 2. **The pilot still decides the same way.** Re-running the seed reproduces
//!    the committed decision list, so a change to `RandomPilot` is visible as a
//!    diff and not as a silently different fuzz corpus.
//! 3. **The hash is stable across runs**, which is the property every replay,
//!    every `insta` snapshot and every bridge restart rests on.
//!
//! # Updating it on purpose
//!
//! When the engine legitimately changes what a game does, regenerate the file
//! with `cargo test -p arena --test golden_replay -- --ignored regenerate` and
//! review the diff — a decision list that changes shape is a protocol change, a
//! hash that changes alone is a rules change.

use std::fs;
use std::path::PathBuf;

use arena::cards::{cards_hash, playable};
use arena::deck::fixture_decks;
use arena::fuzz::TURN_LIMIT;
use arena::pilot::random_pilots;
use arena::replay::{ReplayRequest, replay};
use arena::run::{GameRecord, arena_rules, run_game};

/// The seed the golden game was played on.
const GOLDEN_SEED: &str = "golden-1";

/// Where the committed recording lives.
fn golden_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/replay.json")
}

/// The recording as it is committed.
fn golden() -> ReplayRequest {
    let source = fs::read_to_string(golden_path()).expect("the golden replay is committed");
    serde_json::from_str(&source).expect("the golden replay is a replay request")
}

/// Play the golden game again from its seed.
fn play_golden() -> GameRecord {
    let cards = playable(None).expect("the tokens and fixtures load");
    let decks = fixture_decks(&cards);
    run_game(
        &cards,
        vec![decks[0].clone(), decks[1].clone()],
        GOLDEN_SEED,
        &mut random_pilots(2),
        arena_rules(TURN_LIMIT),
    )
    .expect("the golden game finishes")
}

#[test]
fn the_golden_replay_still_comes_out_the_same() {
    let cards = playable(None).expect("the tokens and fixtures load");
    let request = golden();
    let result = replay(&cards, &request).expect("the golden recording replays");

    insta::assert_json_snapshot!("golden_replay", result);
}

#[test]
fn the_golden_hash_is_the_same_twice() {
    let cards = playable(None).expect("the tokens and fixtures load");
    let request = golden();
    let first = replay(&cards, &request).expect("the golden recording replays");
    let second = replay(&cards, &request).expect("and replays again");
    assert_eq!(first, second, "a replay is not reproducible");
}

#[test]
fn the_seed_still_produces_the_recorded_decisions() {
    let cards = playable(None).expect("the tokens and fixtures load");
    let record = play_golden();
    let request = golden();

    assert_eq!(request.cards_hash, cards_hash(&cards), "the fixture cards moved");
    assert_eq!(request.seed, record.seed);
    assert_eq!(request.decks, record.decks);
    assert_eq!(
        request.decisions, record.decisions,
        "the random pilot decides differently than it did when this was recorded"
    );
}

/// Write the golden recording again. Run on purpose, never in the suite.
#[test]
#[ignore = "regenerates the committed golden replay"]
fn regenerate() {
    let cards = playable(None).expect("the tokens and fixtures load");
    let record = play_golden();
    let request = ReplayRequest::of(&record, &cards, TURN_LIMIT);
    let json = serde_json::to_string_pretty(&request).expect("the request serialises");
    let path = golden_path();
    fs::create_dir_all(path.parent().expect("the golden directory has a parent"))
        .expect("the golden directory can be made");
    fs::write(&path, format!("{json}\n")).expect("the golden replay can be written");
    println!("wrote {}", path.display());
}
