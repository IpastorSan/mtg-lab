//! A pilot that is a trained network, and everything that makes one.
//!
//! The flywheel of `docs/plan.md` § Pilots, in four parts:
//!
//! | Module | Its part |
//! | --- | --- |
//! | [`features`] | a view and a question as fixed-size numbers |
//! | [`record`] | native games with a teacher, written down as (question, answer) records |
//! | [`net`] | the trained weights, read from JSON and run with a hand-rolled multiply |
//! | [`pilot`] | [`PolicyPilot`]: the network flying a seat at engine speed |
//!
//! The training itself is the one piece outside Rust: `training/` (Python,
//! `PyTorch`) reads what [`record`] writes and writes what [`net`] reads.
//! `docs/engine-design.md` § Policy pilot has both formats.
//!
//! # Why the network scores options instead of predicting an id
//!
//! A request's legal answers change every decision — which cards are in hand,
//! which creatures may block — so there is no fixed output layer to predict
//! into. Instead every legal answer becomes a row of features and the network
//! gives each row a score. The answer is always one of the rows, which makes
//! the pilot legal by construction, the same property
//! [`RandomPilot`](crate::RandomPilot) gets from picking out of the request.

pub mod features;
pub mod net;
pub mod pilot;
pub mod record;

pub use crate::policy::features::CardTable;
pub use crate::policy::net::{Network, WeightsError};
pub use crate::policy::pilot::{Policy, PolicyPilot};

#[cfg(test)]
pub(crate) mod tests {
    use std::sync::Arc;

    use engine::advance::{DeckConfig, GameConfig, new_game};
    use engine::state::{CardIndex, PlayerId};
    use engine::view::PlayerView;

    use super::features::OPTION_DIM;
    use super::net::tests::picks_features;
    use super::pilot::Policy;
    use super::record::{RecordOptions, record};
    use crate::cards::fixtures;
    use crate::deck::fixture_decks;
    use crate::fuzz::fuzz_seed_with;
    use crate::run::PilotKind;

    /// Seat zero's view of a fresh fixture game, at its first question.
    pub(crate) fn opening_view(cards: &CardIndex) -> PlayerView {
        let decks = fixture_decks(cards);
        let state = new_game(
            cards,
            GameConfig {
                seed: "policy-test".to_owned(),
                decks: decks.into_iter().take(2).collect::<Vec<DeckConfig>>(),
                starting_player: Some(PlayerId(0)),
                rules: crate::run::arena_rules(30),
            },
        );
        engine::view_for(cards, &state, PlayerId(0))
    }

    /// A policy whose network prefers whatever has the most of `features`.
    fn policy(cards: &CardIndex, features: &[usize]) -> PilotKind {
        PilotKind::Policy {
            policy: Arc::new(Policy::new(picks_features(features), cards)),
            temperature: 0.0,
        }
    }

    #[test]
    fn a_policy_plays_whole_games_that_keep_every_invariant() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        // Option slots 1, 2, 8 and 10 are land, cast, attack and block, and
        // the last relation slot but six is a priority option's mana value: a
        // network that likes all of them curves out and races, which ends a
        // game quickly — a passive one plays to the fuzzer's 150-turn limit,
        // which in a debug build is most of a minute. Every answer must be
        // legal and every invariant hold.
        let pilot = policy(&cards, &[1, 2, 8, 10, OPTION_DIM - 7]);
        for seed in 0..3 {
            let played = fuzz_seed_with(
                &cards,
                vec![decks[seed % 3].clone(), decks[(seed + 1) % 3].clone()],
                &format!("policy-{seed}"),
                &pilot,
            );
            let record = played.expect("a policy game keeps every invariant");
            assert!(
                record.result.winner.is_some(),
                "a racing policy finishes: {:?}",
                record.result
            );
        }
    }

    #[test]
    fn a_recording_writes_as_many_bytes_as_its_records_say() {
        let cards = fixtures().expect("the fixtures load");
        let decks = fixture_decks(&cards);
        let dir = std::env::temp_dir().join(format!("mtg-lab-{}-record", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let summary = record(
            &cards,
            &RecordOptions {
                decks: &decks,
                teacher: &PilotKind::Greedy,
                opponent: &PilotKind::Greedy,
                games: 6,
                seed: "record-test",
                threads: 2,
                turn_limit: 30,
                out_dir: &dir,
            },
        )
        .expect("a recording runs");
        assert_eq!(summary.games + summary.failed, 6);
        assert!(summary.records > 0);
        assert!(summary.by_kind.contains_key("priority"), "{:?}", summary.by_kind);

        // Walk the file record by record with the layout of `record`'s table:
        // if a single length is off, the walk does not land on the end.
        let bytes = std::fs::read(dir.join("records.bin")).expect("records were written");
        let (mut at, mut seen) = (0, 0);
        while at < bytes.len() {
            let options = usize::from(u16::from_le_bytes([bytes[at + 8], bytes[at + 9]]));
            let chosen = usize::from(u16::from_le_bytes([bytes[at + 10], bytes[at + 11]]));
            assert!(chosen < options && options > 1, "record {seen}: {chosen} of {options}");
            at += 12 + 4 * (super::features::STATE_DIM + options * OPTION_DIM);
            seen += 1;
        }
        assert_eq!(at, bytes.len());
        assert_eq!(seen, summary.records);

        // Same seed, one thread: the same bytes.
        let again = dir.join("again");
        record(
            &cards,
            &RecordOptions {
                decks: &decks,
                teacher: &PilotKind::Greedy,
                opponent: &PilotKind::Greedy,
                games: 6,
                seed: "record-test",
                threads: 1,
                turn_limit: 30,
                out_dir: &again,
            },
        )
        .expect("a recording runs");
        assert_eq!(std::fs::read(again.join("records.bin")).expect("written"), bytes);
    }
}
